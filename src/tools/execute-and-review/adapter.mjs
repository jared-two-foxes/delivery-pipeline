import { checkEnvironment } from "../../lib/verification/stage-reuse.mjs";
import { prepareDelivery, deliveryEvent } from "./delivery-context.mjs";
import { DEFAULT_TASK_REVIEW_MODEL } from "../../lib/review/client.mjs";
import { escalationChain } from "../../lib/review/adapter.mjs";
import { automaticResume, currentIdentity } from "../../lib/review/recovery.mjs";
import { continuationReviewModel } from "../../lib/review/escalation.mjs";
import { resolveRoutes, routeModel, changeSize } from "../../lib/review/routing.mjs";
import { stallDecision, infrastructureDecision, reviewEnvironment } from "./retry-policy.mjs";
import { requireFeatureAuthorization } from "../scaffold/feature-authorization.mjs";
import { issueFeature, scaffoldFeatures } from "../scaffold/adapter.mjs";
import { featureInstanceId } from "../../lib/verification/feature-instance.mjs";
import { approvedIssue, issueDesignRequirements, issueRequirements } from "../../lib/scaffold/contracts.mjs";
import { issueExecutionScope } from "../../lib/verification/issue-scope.mjs";
import { verificationChecks, correctionVerification } from "../../lib/verification/checks.mjs";
import { prepareWorkflow, decodeWorkflow, validateWorkflowPreparation } from "./workflow.mjs";
import { executeWorkflow } from "../../lib/commands/workflow.mjs";
import { invoke } from "../../lib/conductor/client.mjs";
import { requireBroadCheckJustifications } from "../../lib/verification/check-scope.mjs";
import { validateBinding } from "../../lib/delivery-state/binding.mjs";
import { snapshot, baselineMismatch } from "../../lib/git/snapshot.mjs";
import { readEvidence, retainEvidence } from "../../lib/evidence/store.mjs";
import { stripInternalReviewArgs, withReviewCheckpoint } from "../../lib/review/checkpoint.mjs";
import { remediationBaseline } from "../../lib/verification/remediation.mjs";
import { carriedAssessments, attemptNormalisations, resumedCarriedAssessments } from "../../lib/verification/carry-forward.mjs";
import { retainAttempt } from "../../lib/evidence/attempts.mjs";
import { ensureWorkDirectory } from "../../lib/git/workspace.mjs";
import { verificationOutcome, requirementBlock } from "../../lib/verification/result.mjs";
import { taskHasNoDelta } from "../../lib/verification/no-delta.mjs";
import {
  readTaskHandoff,
  assertLatestAttempt,
  authenticateAttemptChain,
} from "../../lib/verification/attempt-chain.mjs";
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

// Load OPENCODE_API_KEY from ~/.secrets/opencode-key if not already set, so
// the review engine (review-cli via Conductor) can authenticate the opencode
// provider. Silent no-op if the file is absent or already set.
let managedOpencodeKey;
function refreshManagedCredentials() {
  try {
    if (
      !process.env.OPENCODE_API_KEY ||
      process.env.OPENCODE_API_KEY === managedOpencodeKey
    ) {
      const key = readFileSync(
        path.join(homedir(), ".secrets", "opencode-key"),
        "utf8",
      ).trim();
      if (key) {
        process.env.OPENCODE_API_KEY = key;
        managedOpencodeKey = key;
      }
    }
  } catch {}
}

const SHA = /^[0-9a-f]{40}$/i;
const MAX_WORKFLOW_TIMEOUT_MS = 2147483647;

function outcome(status, stage, fields = {}) {
  return {
    schema: "pi.execute-and-review.result/v1",
    status,
    stage,
    ...fields,
  };
}

// A rejected verification plan is a precheck failure, not a task-context error.
const isBroadCheckError = (error) => error?.code?.startsWith?.("BROAD_CHECK_");
const broadCheckOutcome = (error) =>
  outcome("BLOCKED", "PRECHECK", {
    reason: error.code,
    message: error.message,
    ...(error.findings ? { broadChecks: error.findings } : {}),
  });

async function git(repository, args, signal) {
  const result = await invoke("git", args, {
    cwd: repository,
    signal,
    input: "",
    timeoutMs: 15000,
  });
  if (result.code !== 0) throw new Error("Git preflight failed: " + args[0]);
  return result.stdout.trim();
}

async function requireIssueBinding(directory, scaffoldOptions) {
  const features = await scaffoldFeatures(directory, scaffoldOptions);
  if (features.some((f) => f.validation_status !== "verified")) {
    throw new Error("An unfinished issue workflow requires explicit feature/issue binding; complete its design graph first");
  }
}

/**
 * One attempt. Only Conductor starts Executor, checks and Review. The adapter
 * prepares their input files in Git metadata and validates the resulting protocol.
 */
async function executeAttempt(args, context = {}, options = {}) {
  if (!args.checksOnly) refreshManagedCredentials();
  let repository;
  try {
    if (
      !args ||
      typeof args.requirements !== "string" ||
      !args.requirements.trim() ||
      !args.checksOnly && Buffer.byteLength(args.requirements) >
        (args.reviewContextMaxBytes ?? 200000)
    )
      throw new Error(
        "Nonempty requirements within the review context allowance are required",
      );
    if (typeof args.baseRef !== "string" || !SHA.test(args.baseRef)) {
      throw new Error(
        "baseRef must be the original full 40-character commit SHA",
      );
    }
    const checks = verificationChecks(args);
    if (
      args.workflowTimeoutMs != null &&
      (!Number.isSafeInteger(args.workflowTimeoutMs) ||
        args.workflowTimeoutMs <= 0 ||
        args.workflowTimeoutMs > MAX_WORKFLOW_TIMEOUT_MS)
    ) {
      throw new Error(
        "workflowTimeoutMs must be a positive safe integer no greater than 2147483647",
      );
    }
    if (typeof args.input !== "string")
      throw new Error("input must be executor JSON");
    const execution = JSON.parse(args.input);
    if (!execution || !Array.isArray(execution.operations)) {
      throw new Error("input must contain an executor operations array");
    }
    if (
      args.reviewWallClockBudgetSecs != null &&
      (!Number.isInteger(args.reviewWallClockBudgetSecs) ||
        args.reviewWallClockBudgetSecs <= 0)
    ) {
      throw new Error("reviewWallClockBudgetSecs must be a positive integer");
    }
    if (
      args.reviewMaxTurns != null &&
      (!Number.isInteger(args.reviewMaxTurns) || args.reviewMaxTurns <= 0)
    ) {
      throw new Error("reviewMaxTurns must be a positive integer");
    }
    if (
      args.reviewMaxCostUsd != null &&
      (typeof args.reviewMaxCostUsd !== "number" ||
        !Number.isFinite(args.reviewMaxCostUsd) ||
        args.reviewMaxCostUsd < 0)
    ) {
      throw new Error("reviewMaxCostUsd must be a finite non-negative number");
    }
    if (
      args.reviewMaxToolCalls != null &&
      (!Number.isInteger(args.reviewMaxToolCalls) ||
        args.reviewMaxToolCalls <= 0)
    ) {
      throw new Error("reviewMaxToolCalls must be a positive integer");
    }
    if (
      args.reviewMaxRepeatedActions != null &&
      (!Number.isInteger(args.reviewMaxRepeatedActions) ||
        args.reviewMaxRepeatedActions <= 0)
    ) {
      throw new Error("reviewMaxRepeatedActions must be a positive integer");
    }
    if (
      args.reviewMaxCompletionAttempts != null &&
      (!Number.isInteger(args.reviewMaxCompletionAttempts) ||
        args.reviewMaxCompletionAttempts <= 0)
    ) {
      throw new Error("reviewMaxCompletionAttempts must be a positive integer");
    }
    if (args.reviewResume != null && typeof args.reviewResume !== "boolean")
      throw new Error("reviewResume must be a boolean");
    const directory = path.resolve(
      context.worktree ?? context.directory ?? ".",
    );
    repository = path.resolve(
      await git(directory, ["rev-parse", "--show-toplevel"], context.abort),
    );
    if (!args.task) await requireIssueBinding(repository, options.scaffoldOptions);
    const head = await git(repository, ["rev-parse", "HEAD"], context.abort);
    const base = await git(
      repository,
      ["rev-parse", "--verify", args.baseRef + "^{commit}"],
      context.abort,
    );
    if (head !== base) {
      return outcome("BLOCKED", "PRECHECK", {
        repository,
        reason: "HEAD_CHANGED",
        message:
          "HEAD differs from the task-start baseline; nothing was applied",
      });
    }

    const translatedChecks = checks.map((check, index) => {
      const command =
        index === checks.length - 1 && options.verificationBoundary
          ? options.verificationBoundary
          : check.command;
      return {
        name: check.name,
        program: command[0],
        args: command.slice(1),
        ...(check.successCondition
          ? {
              success_condition: {
                program: check.successCondition[0],
                args: check.successCondition.slice(1),
              },
            }
          : {}),
      };
    });
    const root = await ensureWorkDirectory(repository, "runs");
    const workflow = await prepareWorkflow(
      repository,
      root,
      args,
      translatedChecks,
    );
    options.onPrepared?.(workflow);
    if (options.runWorkflow) return await options.runWorkflow(workflow);
    const { request } = workflow;
    let response, conductor;
    try {
      const runner = await executeWorkflow(request, {
        cwd: repository,
        signal: context.abort,
        timeoutMs: args.workflowTimeoutMs,
        invoke: options.invokeConductor,
        onResponse: raw => {
          response = raw;
          options.onResponse?.(raw);
        },
      });
      conductor = await decodeWorkflow(request, runner, response.code, workflow.inputs);
    } catch (error) {
      if (!response) throw error;
      return outcome("BLOCKED", "CONDUCTOR", {
        repository,
        reason: ["CHECK_MODIFIED_SOURCE", "STAGE_RECEIPT_MISSING"].includes(error.code)
          ? error.code
          : "PROTOCOL_MISMATCH",
        message: error.message,
        request,
        response,
      });
    }
    return outcome(conductor.status, conductor.phase.toUpperCase(), {
      repository,
      conductor,
    });
  } catch (error) {
    return outcome("BLOCKED", "PRECHECK_OR_CONDUCTOR", {
      ...(repository ? { repository } : {}),
      reason: ["WORKFLOW_TIMEOUT", "OUTPUT_LIMIT", "CANCELLED"].includes(
        error.code,
      )
        ? "RESOURCE_PAUSED"
        : error.code === "ENOENT"
          ? "EXECUTABLE_NOT_FOUND"
          : "EXECUTION_ERROR",
      message:
        error.message +
        (repository ? "; inspect the working tree before retrying" : ""),
    });
  }
}

// Hydration runs both before authorization and at execution. Preserve the origin
// of the provisional choice across those calls without accepting a caller flag.
const automaticResumeCandidate = Symbol("automaticResumeCandidate");

// The native delivery tool requires issue binding. This adapter also exposes the
// current Conductor v2 pass for component-level invocation and contract tests.
export async function hydrateContinuation(args, context, { checksOnly = false } = {}) {
  if (args?.verificationRepairReason !== undefined)
    throw new Error("Use contextUpdates.repair_check for verification repairs");
  if (args?.previousAttempt === undefined) return args;
  const repository = path.resolve(
    await git(path.resolve(context.worktree ?? context.directory ?? "."), [
      "rev-parse",
      "--show-toplevel",
    ]),
  );
  const previous = await readEvidence(repository, args.previousAttempt);
  if (
    args.task &&
    ["featureId", "taskId", "designRef"].some(
      (k) => args.task[k] !== previous.task[k],
    )
  )
    throw Object.assign(new Error("Continuation task mismatch"), {
      code: "CONTINUATION_TASK_MISMATCH",
    });
  if (args.baseRef && args.baseRef !== previous.args.baseRef)
    throw Object.assign(
      new Error(
        "baseRef " + args.baseRef + " differs from the baseline of the receipt you continue from (" +
          previous.args.baseRef + "): the branch has moved since that attempt",
      ),
      { code: "CONTINUATION_BASELINE_MISMATCH", consumedAttempts: previous.attempt },
    );

  const callerPlan = args.checks !== undefined;
  if (previous.kind === "issue-zero-handoff")
    throw Object.assign(new Error("No attempt has run. Use execute_and_review with the first check plan."), {
      code: "CONTINUATION_CONTEXT_INVALID",
    });
  const inheritedChecks = verificationChecks(previous.args);
  const checks = callerPlan ? verificationChecks(args) : inheritedChecks;

  if (args.requirements !== undefined && args.requirements !== previous.args.requirements)
    throw new Error("Use contextUpdates.add_obligation to extend retained requirements");

  let reviewModel;
  if (!checksOnly) {
    const chain = args.reviewEscalationModels ?? previous.args.reviewEscalationModels
      ?? configuredReviewEscalation();
    if (chain !== undefined) args = { ...args, reviewEscalationModels: chain };
    if (await automaticResume(args, previous))
      args = { ...args, reviewResume: true, [automaticResumeCandidate]: true };
    reviewModel = continuationReviewModel({
      args, previousArgs: previous.args, previousResult: previous.result,
    }).model;
  }

  return {
    ...previous.args,
    ...args,
    ...(reviewModel === undefined ? {} : { reviewModel }),
    task: previous.task,
    baseRef: previous.args.baseRef,
    input: args.input,
    reviewProbe: args.reviewProbe === true,
    // Per attempt: never inherited from the receipt being continued.
    reviewResume: args.reviewResume === true,
    callerPlan,
    requirements: previous.args.requirements,
    contextUpdates: args.contextUpdates ?? [],
    checks,
  };
}

function configuredReviewEscalation() {
  return process.env.REVIEW_ESCALATION_MODELS === undefined ? undefined : escalationChain();
}

export async function executeAndReview(args, context = {}, options = {}) {
  try {
    args = await hydrateContinuation(args, context, options);
  } catch (error) {
    if (isBroadCheckError(error)) return broadCheckOutcome(error);
    // Keep the specific continuation code the error carries; only an unclassified error is a generic evidence problem.
    return outcome("BLOCKED", "EVIDENCE", {
      reason: /^CONTINUATION_[A-Z_]+$/.test(error.code ?? "") ? error.code : "EVIDENCE_RECOVERY_REQUIRED",
      message: error.message,
    });
  }
  // Checkpoint arguments belong to the adapter: never take them from the caller or inherit them.
  const autoResume = args?.[automaticResumeCandidate];
  if (args) {
    args = stripInternalReviewArgs(args);
    delete args[automaticResumeCandidate];
  }
  if (options.issueWorkflowOnly && !args?.task)
    return outcome("BLOCKED", "PRECHECK", { reason: "ISSUE_REQUIRED" });
  if (!args?.task) {
    if (args?.previousAttempt)
      return outcome("BLOCKED", "PRECHECK", { reason: "TASK_REQUIRED" });
    // Without a task there is no previous attempt to resume, and this path would otherwise ignore the
    // request, apply operations and review from scratch.
    if (args?.reviewResume === true)
      return outcome("BLOCKED", "PRECHECK", {
        reason: "REVIEW_RESUME_UNAVAILABLE",
        message: "Cannot continue the previous review: reviewResume continues a task's previous attempt, so it needs a task and previousAttempt. Nothing was applied.",
      });
    return executeAttempt(args, context, options);
  }
  let repository, before, request, response, boundaryPath, workflow, delivery, instanceId;
  let attempt = 1;
  try {
    if (options.checksOnly) args = { ...args, checksOnly: true, reviewResume: false };
    const chain = args.checksOnly ? undefined : args.reviewEscalationModels ?? configuredReviewEscalation();
    if (chain !== undefined) args = { ...args, reviewEscalationModels: chain };
    validateBinding(args.task);
    if (options.issueWorkflowOnly)
      await requireFeatureAuthorization(args, context, options);
    let checks = verificationChecks(args);
    validateWorkflowPreparation(args);
    // A first attempt chooses the task's verification plan. Continuations inherit
    // the retained plan, so work already in flight is never stranded by this rule.
    if (!args.previousAttempt) {
      try {
        requireBroadCheckJustifications(args);
      } catch (error) {
        if (isBroadCheckError(error)) return broadCheckOutcome(error);
        throw error;
      }
    }
    if (
      args.reviewContextMaxBytes !== undefined &&
      (!Number.isSafeInteger(args.reviewContextMaxBytes) ||
        args.reviewContextMaxBytes < 1024 ||
        args.reviewContextMaxBytes > 8 * 1024 * 1024)
    )
      throw new Error("reviewContextMaxBytes must be between 1024 and 8388608");
    if (
      args.workflowTimeoutMs != null &&
      (!Number.isSafeInteger(args.workflowTimeoutMs) ||
        args.workflowTimeoutMs <= 0 ||
        args.workflowTimeoutMs > MAX_WORKFLOW_TIMEOUT_MS)
    )
      throw new Error("Invalid workflowTimeoutMs");
    repository = path.resolve(
      await git(
        path.resolve(context.worktree ?? context.directory ?? "."),
        ["rev-parse", "--show-toplevel"],
        context.abort,
      ),
    );
    const feature = await issueFeature(repository, args.task, options);
    if (feature) instanceId = featureInstanceId(feature);
    if (options.issueWorkflowOnly && !feature)
      throw new Error(
        "Current recursive issue graph required",
      );
    if (feature) {
      const issue = approvedIssue(feature, args.task);
      if (issue.status !== "in_progress")
        throw new Error(
          "Start the explicit issue with scaffold_tasks before execution",
        );
      if (issue.suspension && !args.previousAttempt) {
        // A suspension before attempt one binds the restored tree but has no plan to inherit.
        const reference = issue.suspension.handoff;
        if (!reference) throw new Error("Resumed issue requires its authenticated handoff");
        const handoff = await readTaskHandoff(repository, reference, args.task);
        if (handoff.kind !== "issue-zero-handoff" || handoff.attempt !== 0 ||
            handoff.recovery.suspensionRef !== issue.suspension.reference)
          throw new Error("Use continue_execution with the latest receipt for this resumed issue");
        args = { ...args, previousAttempt: reference, callerPlan: true };
      }
      if (!args.previousAttempt)
        await assertLatestAttempt(repository, undefined, args.task, 0);
      delivery = await prepareDelivery(
        repository,
        feature,
        issue,
        args,
        options,
      );
      args = delivery.args;
      // Refreshing contract roles or dropping a one-attempt repair note can
      // change the request. Compare the exact carried set a resume would use
      // before choosing the model, checkpoint inputs or fresh-review evidence.
      if (autoResume && !args.checksOnly) {
        const previous = delivery.records.at(-1);
        const reviewCarried = resumedCarriedAssessments(previous, args);
        if (currentIdentity({ ...args, reviewCarried }) !== currentIdentity(previous.args))
          args = { ...args, reviewResume: false };
      }
      if (
        !args.checksOnly && Buffer.byteLength(args.requirements) >
        (args.reviewContextMaxBytes ?? 200000)
      )
        return outcome("BLOCKED", "PAUSED", {
          reason: "RESOURCE_PAUSED",
          message:
            "Persisted review context exceeds its invocation allowance. Retain all obligations and increase reviewContextMaxBytes; no source operations were applied.",
        });
      // With no explicit or inherited review model, a configured size route may start the review higher.
      // The choice is retained in the args, so the attempt reconstructs and authenticates as usual.
      if (!args.checksOnly && args.reviewModel === undefined && !args.reviewResume) {
        const routed = routeModel(resolveRoutes(),
          await changeSize(repository, args.baseRef, ":working", args.requirements));
        if (routed) args = { ...args, reviewModel: routed };
      }
      if (!args.checksOnly) options.onReviewModel?.(args.reviewModel ?? DEFAULT_TASK_REVIEW_MODEL, args.reviewResume === true);
      checks = verificationChecks(args);
      args = {
        ...args,
        reviewEnvironment: args.checksOnly ? null : await reviewEnvironment(args),
        checkEnvironment: await checkEnvironment(
          repository,
          args.checkEnvironmentInputs,
        ),
      };
      const stalled = stallDecision(delivery.records, args);
      const infra = args.checksOnly ? null : infrastructureDecision(
        delivery.records,
        args.reviewEnvironment,
        Date.now(),
        args.reviewProbe === true &&
          JSON.parse(args.input).operations.length === 0,
      );
      const priorBudget = delivery.records.at(-1)?.args;
      const changedBudget =
        (priorBudget &&
          [
            "reviewModel",
            "reviewWallClockBudgetSecs",
            "reviewMaxCostUsd",
            "reviewMaxTurns",
            "reviewMaxToolCalls",
            "reviewMaxCompletionAttempts",
            "workflowTimeoutMs",
            "reviewContextMaxBytes",
          ].some((k) => args[k] !== priorBudget[k])) ||
        args.contextUpdates?.some((u) => u.kind === "repair_check");
      if (
        stalled ||
        (infra && !(infra.reason === "RESOURCE_PAUSED" && changedBudget))
      )
        return outcome("BLOCKED", "PAUSED", stalled ?? infra);
      await issueExecutionScope(repository, feature, args);
      if (
        issue.status !== "in_progress" ||
        !args.requirements.includes(issueDesignRequirements(issue))
      )
        throw new Error(
          "Start the explicit issue and include its complete approved design in fixed requirements",
        );
      if (issue.suspension && !args.previousAttempt)
        throw new Error("Resumed issue requires its authenticated handoff");
      if (!args.previousAttempt)
        await assertLatestAttempt(repository, undefined, args.task, 0);
      else {
        const chain = await authenticateAttemptChain(
          repository,
          args.previousAttempt,
          args.task,
        );
        if (
          issue.suspension &&
          !chain.records.some(
            (r) =>
              ["issue-handoff", "issue-zero-handoff"].includes(r.kind) &&
              r.recovery.suspensionRef === issue.suspension.reference,
          )
        )
          throw new Error(
            "Suspended issue requires its authenticated continuation chain",
          );
      }
    }
    before = await snapshot(repository);
    if (before.bookkeepingVisible)
      return outcome("BLOCKED", "PRECHECK", {
        repository,
        reason: "SCAFFOLD_REVIEW_SCOPE",
        message:
          "Scaffold state would enter the review diff; establish an authorised ignore rule before execution",
      });
    if (args.previousAttempt) {
      const previous = await readEvidence(repository, args.previousAttempt);
      await assertLatestAttempt(
        repository,
        args.previousAttempt,
        args.task,
        previous.attempt,
      );
      if (
        ["rebase-handoff", "issue-handoff", "issue-zero-handoff"].includes(
          previous.kind,
        )
      )
        await readTaskHandoff(repository, args.previousAttempt, args.task);
      if (
        ["featureId", "taskId", "designRef"].some(
          (k) => previous.task[k] !== args.task[k],
        ) ||
        previous.args.baseRef !== args.baseRef
      )
        throw new Error(
          "Previous attempt task/design or baseRef mismatch; copy continuation fields from inspect_issue_attempt",
        );
      if (
        previous.kind !== "issue-zero-handoff" &&
        !correctionVerification(previous, args)
      )
        throw new Error(
          "Verification plan mismatch; use structured repair_check updates and preserve check names/order, coverage and success conditions",
        );
      if (previous.result.status === "PASSED")
        throw new Error(
          "Previous attempt already PASSED; recover checkpoint finalization instead of reapplying operations",
        );
      if (
        before.head !== previous.after.head ||
        before.digest !== previous.after.digest ||
        before.tree !== previous.after.tree
      )
        throw Object.assign(
          new Error(
            "Current source/index or HEAD differs from the previous attempt after snapshot; preserve changes and record them with reconcile_external_changes (working-tree changes) or inspect_feature_drift (new commits) before continuing",
          ),
          {
            code: "CONTINUATION_RECEIPT_INAPPLICABLE",
            consumedAttempts: previous.attempt,
          },
        );
      attempt = previous.attempt + 1;
      if (!Number.isSafeInteger(attempt))
        throw new Error("Invalid invocation sequence");
    } else if (!before.clean) {
      return outcome("BLOCKED", "PRECHECK", {
        repository,
        reason: "CHECKPOINT_REQUIRED",
        message:
          "Working tree contains changes without a continuation receipt. If a prior attempt applied them, inspect_issue_attempt and supply its latest reference as previousAttempt; author corrections against that retained tree. Otherwise preserve and reconcile the unrelated changes",
      });
    }
    else {
      const mismatch = baselineMismatch(repository, before, args.baseRef);
      if (mismatch)
        return outcome("BLOCKED", "PRECHECK", {
          repository,
          reason: "WORKTREE_NOT_NORMALIZED",
          message:
            "The working tree is clean for Git but re-hashes to tree " + mismatch.snapshotTree + ", not the baseline tree " +
            mismatch.baselineTree + ". Git's line-ending/filter settings (core.autocrlf, .gitattributes) differ from those the files were checked out under. Nothing was applied.",
        });
    }
    // Ask review-cli to checkpoint, and when the caller asked to continue the previous review, find
    // that attempt's checkpoint. The path is derived from retained evidence, never taken from the
    // caller, and is part of the retained args so the command list can be reconstructed exactly.
    const reviewArgs = args.checksOnly ? { args } : await withReviewCheckpoint(args, (reference) =>
      readEvidence(repository, reference),
    );
    if (reviewArgs.problem)
      return outcome("BLOCKED", "PRECHECK", {
        repository,
        reason: "REVIEW_RESUME_UNAVAILABLE",
        message: "Cannot continue the previous review: " + reviewArgs.problem + ". Nothing was applied; rerun with reviewResume: false to start the review over.",
      });
    args = reviewArgs.args;
    // A verification-only retry over the previous attempt's unchanged tree and context keeps the requirement
    // assessments that attempt's review verified, and asks this review only about the rest. A resumed review
    // continues the previous attempt's conversation, which was asked exactly what that attempt did not carry, so
    // it keeps exactly that attempt's carried set: the request, and so the resume identity, stay the same.
    if (!args.checksOnly && args.previousAttempt) {
      const previousRecord = await readEvidence(repository, args.previousAttempt);
      const carried = args.reviewResumeFrom
        ? resumedCarriedAssessments(previousRecord, args)
        : carriedAssessments(previousRecord, args, before, instanceId);
      if (carried.length) args = { ...args, reviewCarried: carried };
      if (args.reviewResumeFrom && currentIdentity(args) !== currentIdentity(previousRecord.args))
        return outcome("BLOCKED", "PRECHECK", { repository, reason: "REVIEW_RESUME_UNAVAILABLE",
          message: "Review criteria or obligations changed. Retry with reviewResume: false." });
      const remediation = args.reviewResumeFrom ? previousRecord.args.reviewRemediation
        : remediationBaseline(previousRecord, args, before, instanceId);
      if (remediation) args = { ...args, reviewRemediation: remediation };
    }
    // Write intent before applying anything so a killed Pi session leaves the
    // original baseline, requirements and attempt count discoverable.
    const startedReference = await retainEvidence(repository, {
      repository,
      ...(instanceId ? { featureInstanceId: instanceId } : {}),
      task: args.task,
      attempt,
      args,
      before,
      after: before,
      result: outcome("BLOCKED", "STARTED", {
        reason: "INTERRUPTED_OR_RUNNING",
      }),
    });
    if (delivery)
      delivery.journal = await deliveryEvent(
        repository,
        args.task,
        delivery.journal,
        {
          kind: "begun",
          reference: startedReference,
          previous: args.previousAttempt ?? null,
          sequence: attempt,
        },
        { ...options, featureInstanceId: delivery.instanceId },
      );
    const finishDelivery = async (result) => {
      if (
        delivery &&
        result.evidence?.reference &&
        result.evidence.reference !== startedReference
      )
        delivery.journal = await deliveryEvent(
          repository,
          args.task,
          delivery.journal,
          {
            kind: "finished",
            started: startedReference,
            reference: result.evidence.reference,
          },
          { ...options, featureInstanceId: delivery.instanceId },
        );
      return result;
    };
    boundaryPath = path.join(
      await ensureWorkDirectory(repository, "attempts"),
      randomUUID() + ".boundary",
    );
    const verificationBoundary = [
      process.execPath,
      fileURLToPath(new URL("./test-boundary.mjs", import.meta.url)),
      JSON.stringify({
        command: checks.at(-1).command,
        repository,
        output: boundaryPath,
      }),
    ];
    if (options.pipeline) {
      let invoked = false;
      const result = await executeAttempt(args, context, {
        verificationBoundary,
        runWorkflow: (workflow) => {
          invoked = true;
          return options.pipeline({
            repository,
            args,
            before,
            attempt,
            startedReference,
            boundaryPath,
            workflow,
          });
        },
      });
      if (invoked) return await finishDelivery(result);
      const after = await snapshot(repository);
      const reference = await retainAttempt(repository, {
        repository,
      ...(instanceId ? { featureInstanceId: instanceId } : {}),
        task: args.task,
        attempt,
        args,
        before,
        after,
        startedReference,
        result,
      });
      return await finishDelivery({
        ...result,
        evidence: { reference, task: args.task, attempt },
      });
    }
    let result = await executeAttempt(args, context, {
      verificationBoundary,
      onPrepared: (prepared) => {
        workflow = prepared;
        request = prepared.request;
      },
      invokeConductor: options.invokeConductor,
      onResponse: raw => { response = raw; },
    });
    const after = await snapshot(repository);
    const unmet = result.status === "PASSED"
      ? verificationOutcome(result, args, { noDelta: taskHasNoDelta(repository, args.baseRef, after.tree) })
      : null;
    if (unmet?.reason) {
      // A required requirement the review left unassessed or unresolved: name the ids, not a generic gate failure.
      result = outcome("BLOCKED", "EVIDENCE", {
        repository, reason: unmet.reason, message: unmet.message, requirements: unmet.ids,
        requirementDetail: { unresolved: unmet.unresolved, unassessed: unmet.unassessed }, conductor: result.conductor,
      });
    } else if (unmet !== null) {
      result = outcome("BLOCKED", "EVIDENCE", {
        repository,
        reason: "INCOMPLETE_VERIFICATION",
        message:
          "PASSED lacks successful execution, requested verification checks, an APPROVED independent review " +
          "or the required assessments: " + unmet.message,
        conductor: result.conductor,
      });
    } else if (result.status === "BLOCKED" && !result.reason) {
      // A review.request/v2 review that stopped without answering required requirements (SA-701.1.4).
      const block = requirementBlock(result.conductor?.review, args);
      if (block) result = { ...result, reason: block.reason, message: block.message, requirements: block.ids,
          requirementDetail: { unresolved: block.unresolved, unassessed: block.unassessed } };
    }
    let reviewSnapshot = null;
    try {
      reviewSnapshot = JSON.parse(await readFile(boundaryPath, "utf8"));
    } catch {}
    if (
      result.status === "PASSED" &&
      (!reviewSnapshot ||
        reviewSnapshot.head !== before.head ||
        reviewSnapshot.tree !== after.tree ||
        reviewSnapshot.digest !== after.digest ||
        reviewSnapshot.bookkeepingVisible)
    ) {
      result = outcome("BLOCKED", "EVIDENCE", {
        repository,
        reason: "REVIEW_SNAPSHOT_CHANGED",
        message:
          "Missing post-verification review boundary or source/index changed during independent review",
        actualResult: result,
      });
    }
    if (after.head !== before.head)
      result = outcome("BLOCKED", "EVIDENCE", {
        repository,
        reason: "HEAD_CHANGED",
        actualResult: result,
      });
    try {
      const reference = await retainAttempt(repository, {
        repository,
      ...(instanceId ? { featureInstanceId: instanceId } : {}),
        task: args.task,
        attempt,
        args,
        before,
        after,
        startedReference,
        request: request ?? null,
        response: response ?? null,
        workflow: workflow ?? null,
        reviewSnapshot,
        result,
        // Additive: how the review's requirement ids were matched to canonical ids (empty when all exact). Read
        // from the reviewed result even when a later snapshot or HEAD check wrapped it in `actualResult`.
        requirementNormalisations: attemptNormalisations(args, result),
      });
      return await finishDelivery({
        ...result,
        evidence: { reference, task: args.task, attempt },
      });
    } catch (error) {
      return outcome("BLOCKED", "EVIDENCE", {
        repository,
        reason: "EVIDENCE_RETENTION_FAILED",
        message: error.message,
        actualResult: result,
      });
    }
  } catch (error) {
    return outcome("BLOCKED", "PRECHECK_OR_EVIDENCE", {
      ...(repository ? { repository } : {}),
      reason: error.code?.startsWith("CONTINUATION_")
        ? error.code
        : "TASK_CONTEXT_INVALID",
      consumedAttempts: error.consumedAttempts,
      message:
        error.message +
        "; inspect persisted state and working tree before retrying",
    });
  } finally {
    if (boundaryPath) await rm(boundaryPath, { force: true }).catch(() => {});
  }
}
