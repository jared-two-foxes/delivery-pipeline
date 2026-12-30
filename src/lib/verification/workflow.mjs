// Reconstruct and authenticate immutable Executor/check/Review contracts.
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";
import { runnerExitCodes, validateRunner } from "../conductor/client.mjs";

import { executorInput, executorStep, validateExecutorResult } from "../executor/client.mjs";
import { CONTEXT_JSON_PREFIX, CONTEXT_JSON_SUFFIX } from "../delivery-state/delivery-context.mjs";
import { reviewCheckpointPath } from "../review/checkpoint.mjs";
import {
  deliveryReviewSettings,
  reviewRequest,
  reviewRequestV2,
  REVIEW_REQUEST_V2,
  reviewStep,
  validateReviewResult,
} from "../review/client.mjs";
import { reviewObligations } from "./obligations.mjs";

const requireValue = (ok, message) => {
  if (!ok) throw new Error(message);
};

const digest = (value) => createHash("sha256").update(value).digest("hex");
const sortKeys = (v) =>
  Array.isArray(v) ? v.map(sortKeys)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]))
      : v;

// Identity of the review criteria for `review-cli --resume-identity`. The rendered requirements embed a JSON
// context whose key order depends on whether it was built in this process or reloaded from the (key-sorted)
// delivery store, so the raw text digest differs between otherwise identical attempts and review-cli rejects
// the resume as "a different request". Re-serialize that JSON with sorted keys before hashing.
export function criteriaIdentity(requirements) {
  const start = requirements.indexOf(CONTEXT_JSON_PREFIX);
  const end = requirements.lastIndexOf(CONTEXT_JSON_SUFFIX);
  let text = requirements;
  if (start >= 0 && end > start) {
    const from = start + CONTEXT_JSON_PREFIX.length;
    try {
      text = requirements.slice(0, from) + JSON.stringify(sortKeys(JSON.parse(requirements.slice(from, end)))) +
        requirements.slice(end);
    } catch { /* not the rendered form: hash the text as given */ }
  }
  return "sha256:" + digest(text);
}
const guard = fileURLToPath(new URL("./input-guard.mjs", import.meta.url));
export const reviewCondition = {
  program: process.execPath,
  args: [fileURLToPath(new URL("./review-condition.mjs", import.meta.url))],
};
export function guarded(name, program, args, files, retainedInputs = []) {
  return {
    name,
    program: process.execPath,
    args: [
      guard,
      JSON.stringify({
        program,
        args,
        inputs: files.map(([file, contents]) => ({
          file,
          sha256: digest(contents),
        })).concat(retainedInputs),
      }),
    ],
  };
}

export function guardedReview(review, args) {
  const retained = args.reviewResumeDigest
    ? [{ file: args.reviewResumeFrom, sha256: args.reviewResumeDigest }] : [];
  return guarded("review", review.program, review.args, review.files, retained);
}

export function reviewRequirements(args) {
  const repairs = (args.contextUpdates ?? []).filter(update => update.kind === "repair_check");
  const requirements = args.requirements + carriedNote(args);
  if (!repairs.length) return requirements;
  return (
    requirements +
    "\n\nVerification command repair (does not change the criteria above):\n" +
    repairs.map(update => update.reason).join("\n") +
    "\nPrior attempt: " +
    args.previousAttempt +
    "\nCurrent verification plan: " +
    JSON.stringify(args.checks) +
    "\nReview that the repaired commands still exercise the approved coverage; a successful no-op is not verification."
  );
}

/**
 * What a verification-only retry tells its reviewer about requirements carried forward (carry-forward.mjs): they
 * were verified by an earlier review of this same tree and context, are left out of the request's obligations, and
 * must not be answered, because review-cli's completion gate rejects any id outside the obligations. This
 * overrides the context's general instruction to assess every entry in `requirements`. Empty without a carry.
 */
function carriedNote(args) {
  const carried = (args.reviewCarried ?? []).map((a) => a.obligation_id);
  if (!carried.length) return "";
  return "\n\nCarried forward: an earlier independent review of this same tree and context already verified " +
    carried.join(", ") + ". These are not in this request's obligations: do not assess them. Give one " +
    "obligation_assessments entry for each id in the request's obligations and for no other id; the completion " +
    "gate rejects any other id. They remain context for judging the change.";
}

/**
 * The task review request. New attempts send `review.request/v2` (rendered criteria as `context`, enforced items
 * as `obligations`); `schema` "review.request/v1" re-derives the request of an attempt retained before v2.
 */
export function taskReviewRequest(repository, args, directory, schema = REVIEW_REQUEST_V2) {
  return schema === REVIEW_REQUEST_V2
    ? reviewRequestV2({ repository, base: args.baseRef, head: ":working", context: reviewRequirements(args),
      obligations: reviewObligations(args) })
    : reviewRequest(repository, args.baseRef, ":working", path.join(directory, "requirements.md"));
}

// Resume identity: the criteria, plus the obligations for a v2 request, so a resume after an obligation change
// (a new finding, a closed one) is refused rather than continuing a review that answered different questions.
export function reviewResumeIdentity(inputs) {
  const criteria = criteriaIdentity(inputs.requirements);
  // With no obligations the identity is the criteria alone, as for v1.
  const obligations = inputs.review?.schema === REVIEW_REQUEST_V2 ? inputs.review.obligations : [];
  return obligations.length ? "sha256:" + digest(criteria + "\n" + JSON.stringify(obligations)) : criteria;
}

export function deliveryReviewStep(directory, args, inputs, program) {
  const settings = deliveryReviewSettings(args);
  return reviewStep(path.join(directory, "review.json"), inputs.review, inputs.requirements,
    settings, {
      program,
      ledgerPath: path.join(directory, "review-ledger.jsonl"),
      ...(settings.checkpoint ? {
        checkpointPath: reviewCheckpointPath(directory),
        // The review receives these criteria plus per-attempt check evidence (review-handoff.mjs), so its
        // requirements text differs on every attempt. Bind the checkpoint to the criteria alone.
        resumeIdentity: reviewResumeIdentity(inputs),
      } : {}),
      ...(settings.resumeFrom ? { resumeFrom: settings.resumeFrom } : {}),
    });
}

// Authenticate retained request contents without depending on mutable request/log
// files still being present. The receipt retains these inputs and parsed tool output.
export function authenticateWorkflow(workflow, request, args, repository) {
  requireValue(
    equal(workflow?.request, request) &&
      request.schema === "conductor.request/v2" &&
      request.working_directory === repository &&
      path.isAbsolute(request.output_directory),
    "Retained workflow mismatch",
  );
  const directory = request.output_directory;
  requireValue(
    equal(workflow.inputs.execution, executorInput(args.input)) &&
      workflow.inputs.requirements === reviewRequirements(args) &&
      // A retained v1 attempt re-derives its v1 request; anything else must be this attempt's v2 request.
      equal(workflow.inputs.review, args.checksOnly ? null : taskReviewRequest(repository, args, directory,
        workflow.inputs.review?.schema === "review.request/v1" ? "review.request/v1" : REVIEW_REQUEST_V2)),
    "Retained tool input mismatch",
  );
  const first = request.commands[0],
    last = request.commands.at(-1);
  const guardPath = first.args[0];
  requireValue(guardPath === guard && (args.checksOnly || last.args[0] === guard),
    "Retained Executor/Review invocation mismatch");
  const executorProgram = JSON.parse(first.args[1]).program;

  const execution = executorStep(path.join(directory, "executor.json"), workflow.inputs.execution, executorProgram);
  if (args.checksOnly) {
    requireValue(equal(first, guarded("executor", execution.program, execution.args, execution.files)),
      "Retained Executor invocation mismatch");
    return request.commands.slice(1);
  }
  const reviewProgram = JSON.parse(last.args[1]).program;
  const review = deliveryReviewStep(directory, args, workflow.inputs, reviewProgram);
  const reviewInvocation = guardedReview(review, args);
  requireValue(
    [executorProgram, reviewProgram].every(
      (program) =>
        typeof program === "string" &&
        program.trim() &&
        !program.includes("\0"),
    ) &&
      equal(first, guarded("executor", execution.program, execution.args, execution.files)) &&
      equal(last, {
        ...reviewInvocation,
        success_condition: reviewCondition,
      }),
    "Retained Executor/Review invocation mismatch",
  );
  return request.commands.slice(1, -1);
}

// Pure reconstruction also authenticates the immutable normalized receipt later.
export function normalizeWorkflow(
  request,
  runner,
  toolOutputs,
  code,
  expectedSchema = "conductor.result/v2",
  expectedOperations,
) {
  validateRunner(request, runner, code, expectedSchema);
  requireValue(
    Number.isSafeInteger(expectedOperations) && expectedOperations >= 0,
    "Missing retained operation count",
  );
  if (expectedSchema === "pi.command-results/v1") {
    const conditionReceipts = runner.conditionReceipts;
    requireValue(
      Array.isArray(runner.receipts) &&
        runner.receipts.length === runner.commands.length &&
        Array.isArray(conditionReceipts) &&
        conditionReceipts.length === runner.commands.length,
      "Missing command receipts",
    );
    for (const [index, record] of runner.commands.entries()) {
      const receipt = runner.receipts[index];
      if (!receipt) {
        requireValue(
          record.status === "BLOCKED",
          "Missing successful command receipt",
        );
        continue;
      }
      requireValue(
        receipt.schema === "pi.command-receipt/v1" &&
          receipt.index === index &&
          receipt.name === record.name &&
          receipt.program === record.program &&
          equal(receipt.args, record.args) &&
          receipt.exit_code === record.exit_code &&
          receipt.status ===
            (receipt.error || receipt.signal || receipt.exit_code === null
              ? "BLOCKED"
              : receipt.exit_code === 0
                ? "PASSED"
                : "FAILED") &&
          (record.status === "BLOCKED" ||
            record.condition ||
            receipt.status === record.status),
        "Command receipt mismatch",
      );
      const conditionReceipt = conditionReceipts[index];
      if (
        record.status === "PASSED" &&
        request.commands[index].success_condition
      )
        requireValue(
          conditionReceipt?.schema === "pi.condition-receipt/v1" &&
            conditionReceipt.index === index &&
            conditionReceipt.program === record.condition.program &&
            equal(conditionReceipt.args, record.condition.args) &&
            conditionReceipt.status === record.condition.status &&
            conditionReceipt.exit_code === record.condition.exit_code &&
            conditionReceipt.commandReceiptSha256 ===
              digest(JSON.stringify(receipt)),
          "Missing authenticated condition decision",
        );
      else if (!request.commands[index].success_condition)
        requireValue(conditionReceipt === null, "Unexpected condition receipt");
    }
  }
  const results = runner.commands;
  let execution = null,
    review = null,
    failure = null,
    status = "BLOCKED",
    phase = "execution";
  if (results[0]?.exit_code != null) {
    execution = JSON.parse(toolOutputs.execution);
    if (execution?.schema === "pi.tool-invocation-error/v1") {
      failure = execution;
      execution = null;
    } else {
      validateExecutorResult(execution, results[0].exit_code, expectedOperations);
    }
  }
  const hasReview = equal(request.commands.at(-1).success_condition, reviewCondition);
  const checks = results.slice(1, request.commands.length - Number(hasReview));
  if (results.length > 1) phase = "verification";
  if (hasReview && results.length === request.commands.length) {
    phase = "review";
    const last = results.at(-1);
    // Validation/setup errors from Review are BLOCKED, not correction requests.
    if (last.exit_code != null && [0, 1, 3].includes(last.exit_code))
      review = validateReviewResult(JSON.parse(toolOutputs.review), last.exit_code);
    else if (toolOutputs.review) {
      const error = JSON.parse(toolOutputs.review);
      if (error.schema_version === "agent.error/v1")
        failure = { category: "review_engine", code: error.code };
      else if (error.schema === "pi.tool-invocation-error/v1")
        failure = {
          category:
            error.category === "invocation"
              ? "review_engine"
              : "evidence_integrity",
          code: error.code,
        };
    }
  }
  if (runner.status !== "BLOCKED") {
    if (!hasReview && phase === "verification" && runner.status === "PASSED") status = "PASSED";
    else if (phase === "review")
      status =
        review?.status === "APPROVED" && runner.status === "PASSED"
          ? "PASSED"
          : review?.status === "CHANGES_REQUESTED"
            ? "NEEDS_DESIGN"
            : "BLOCKED";
    else if (runner.status === "FAILED")
      status = results.at(-1)?.exit_code == null ? "BLOCKED" : "NEEDS_DESIGN";
  }
  return {
    schema: "pi.conductor-result/v1",
    status,
    phase,
    execution,
    checks,
    review,
    request,
    runner,
    toolOutputs,
    expectedOperations,
    ...(failure ? { failure } : {}),
    ...(runner.error ? { error: runner.error } : {}),
  };
}

export function authenticNormalized(conductor) {
  try {
    const schema = conductor.runner.schema;
    if (!["conductor.result/v2", "pi.command-results/v1"].includes(schema))
      return false;
    return equal(
      conductor,
      normalizeWorkflow(
        conductor.request,
        conductor.runner,
        conductor.toolOutputs,
        runnerExitCodes[conductor.runner.status],
        schema,
        conductor.expectedOperations,
      ),
    );
  } catch {
    return false;
  }
}
