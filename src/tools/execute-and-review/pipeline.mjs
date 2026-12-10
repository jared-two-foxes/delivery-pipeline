import { reusePlan } from "../../lib/verification/stage-reuse.mjs";
import {
  ledgerEventCount,
  readStageTimings,
  stopwatch,
  taskTimings,
} from "../../lib/verification/timings.mjs";
// One Conductor request, including the final Git commit command. Process receipts
// make the verified prefix available inside that list, before Conductor returns.
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  open,
  readFile,
  writeFile,
  readdir,
  lstat,
  realpath,
  rm,
} from "node:fs/promises";
import { isDeepStrictEqual as equal } from "node:util";
import { validateRunner, runConductor, toolOutput, DEFAULT_TIMEOUT_MS } from "../../lib/conductor/client.mjs";
import { normalizeWorkflow } from "../../lib/verification/workflow.mjs";
import { snapshot } from "../../lib/git/snapshot.mjs";
import { retainEvidence, readEvidence } from "../../lib/evidence/store.mjs";
import { retainAttempt, taskReceipts } from "../../lib/evidence/attempts.mjs";
import { verificationFailure, verificationOutcome, requirementBlock } from "../../lib/verification/result.mjs";
import { requirementNormalisations } from "../../lib/verification/requirements.mjs";
import { taskHasNoDelta } from "../../lib/verification/no-delta.mjs";
import { requireFeatureAuthorization } from "../scaffold/feature-authorization.mjs";
import { assertLatestAttempt } from "../../lib/verification/attempt-chain.mjs";
import { authenticateTaskEvidence } from "../../lib/verification/task-evidence.mjs";
import { git } from "../../lib/git/tree.mjs";
import { taskReviewHandoff, testCounts } from "../../lib/verification/review-evidence.mjs";
import { createHash } from "node:crypto";
import { lockBody } from "../../lib/verification/terminal-lock.mjs";
import { createReadStream } from "node:fs";
const requireValue = (ok, message) => {
  if (!ok) throw new Error(message);
};
const result = (status, stage, fields = {}) => ({
  schema: "pi.execute-and-review.result/v1",
  status,
  stage,
  ...fields,
});
const exit = (status) => ({ PASSED: 0, FAILED: 1, BLOCKED: 2 })[status];
async function logDigest(file) {
  const info = await lstat(file);
  requireValue(
    info.isFile() && !info.isSymbolicLink(),
    "Unsafe retained log file",
  );
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function preview(file) {
  const info = await lstat(file);
  requireValue(
    info.isFile() && !info.isSymbolicLink(),
    "Unsafe retained log file",
  );
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(4 * 16385);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
        length,
      );
      if (!bytesRead) break;
      length += bytesRead;
    }
    const chars = Array.from(buffer.subarray(0, length).toString("utf8"));
    let tail = chars.slice(16384).join("");
    if (info.size > length) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        buffer.length,
        Math.max(length, info.size - buffer.length),
      );
      tail += "\n" + buffer.subarray(0, bytesRead).toString("utf8");
    }
    return [chars.slice(0, 16384).join(""), chars.length > 16384, tail];
  } finally {
    await handle.close();
  }
}

async function logsFor(plan) {
  const root = plan.workflow.request.output_directory;
  const dirs = [];
  for (const name of await readdir(root)) {
    const file = path.join(root, name),
      info = await lstat(file);
    if (info.isDirectory() && !info.isSymbolicLink())
      dirs.push(await realpath(file));
  }
  requireValue(
    dirs.length === 1,
    "Missing or ambiguous Conductor log directory",
  );
  return dirs[0];
}

async function readStageReceipt(file) {
  const info = await lstat(file);
  requireValue(info.isFile() && !info.isSymbolicLink(), "Unsafe stage receipt");
  return readFile(file);
}

// The end of a stage's stderr, where the stage appends its own error. `preview` keeps only the head of a
// long log in `stderr` and the end of the file in `tail`, so a truncated log must be read from the tail.
export function stageStderrEnd(stderr, truncated, tail, limit = 600) {
  return String(truncated ? tail : stderr).trim().slice(-limit);
}

export async function stageResults(plan, attempted, rawRunner) {
  const commands = [],
    receipts = [],
    conditionReceipts = [],
    directory = await logsFor(plan);
  const specs = plan.workflow.request.commands;
  for (let index = 0; index < attempted; index++) {
    const spec = specs[index];
    const root = plan.workflow.request.output_directory;
    requireValue(
      plan.stages[index].receipt === path.join(root, `${index}.receipt.json`) &&
        (!spec.success_condition ||
          plan.stages[index].conditionReceipt ===
            path.join(root, `${index}.condition.json`)),
      "Stage receipt path is outside its assigned location",
    );
    let receipt = null,
      receiptBytes;
    try {
      receiptBytes = await readStageReceipt(plan.stages[index].receipt);
      receipt = JSON.parse(receiptBytes);
    } catch {}
    if (receipt)
      requireValue(
        receipt.schema === "pi.command-receipt/v1" &&
          receipt.index === index &&
          receipt.name === spec.name &&
          receipt.program === spec.program &&
          equal(receipt.args, spec.args) &&
          receipt.status ===
            (receipt.error ||
            receipt.signal ||
            !Number.isInteger(receipt.exit_code)
              ? "BLOCKED"
              : receipt.exit_code === 0
                ? "PASSED"
                : "FAILED"),
        "Stage receipt identity mismatch",
      );
    // Review accepts check evidence for exactly one source snapshot, so a check must leave the tree as it found
    // it. Say so as soon as the receipt shows otherwise, naming the check, instead of letting the review stage
    // fail later for a reason the caller never sees.
    if (
      receipt?.sourceBefore &&
      receipt?.sourceAfter &&
      !equal(receipt.sourceBefore, receipt.sourceAfter)
    )
      throw Object.assign(
        new Error(
          'Check "' + spec.name + '" changed the source while it ran, so Review cannot accept its evidence. ' +
            "Verification checks must be read-only: use the non-modifying form (for example `cargo fmt --check`, " +
            "not `cargo fmt`) and make edits through executor operations. The changes it made are kept in the working tree.",
        ),
        { code: "CHECK_MODIFIED_SOURCE" },
      );
    const stdout_path = path.join(
      directory,
      String(index).padStart(6, "0") + ".stdout",
    );
    const stderr_path = path.join(
      directory,
      String(index).padStart(6, "0") + ".stderr",
    );
    const [stdout, stdout_truncated, stdoutTail] = await preview(stdout_path);
    const [stderr, stderr_truncated, stderrTail] = await preview(stderr_path);
    let status = receipt?.status ?? "BLOCKED",
      condition,
      proof = null;
    if (spec.success_condition) {
      try {
        proof = JSON.parse(
          await readStageReceipt(plan.stages[index].conditionReceipt),
        );
      } catch {}
      if (proof)
        requireValue(
          receiptBytes &&
            proof.schema === "pi.condition-receipt/v1" &&
            proof.index === index &&
            proof.program === spec.success_condition.program &&
            equal(proof.args, spec.success_condition.args) &&
            proof.commandReceiptSha256 ===
              createHash("sha256").update(receiptBytes).digest("hex") &&
            proof.status ===
              (proof.error || proof.signal || proof.exit_code === null
                ? "BLOCKED"
                : proof.exit_code === 0
                  ? "PASSED"
                  : "FAILED"),
          "Condition receipt mismatch",
        );
      status = proof?.status ?? "BLOCKED";
      const out = path.join(
        directory,
        String(index).padStart(6, "0") + ".condition.stdout",
      );
      const err = path.join(
        directory,
        String(index).padStart(6, "0") + ".condition.stderr",
      );
      const [cstdout, ctruncated] = proof ? await preview(out) : ["", false];
      const [cstderr, cetruncated] = proof ? await preview(err) : ["", false];
      condition = {
        ...spec.success_condition,
        status,
        exit_code: proof?.exit_code ?? null,
        stdout: cstdout,
        stderr: cstderr,
        stdout_truncated: ctruncated,
        stderr_truncated: cetruncated,
        ...(proof ? { stdout_path: out, stderr_path: err } : {}),
        ...(proof?.error ? { error: proof.error } : {}),
      };
    }
    // A stage that died before writing its receipt reports why on its own stderr; show that, not a bare mismatch.
    if (
      rawRunner &&
      !receipt &&
      rawRunner.commands[index].status !== status &&
      rawRunner.commands[index].exit_code === 125 &&
      stageStderrEnd(stderr, stderr_truncated, stderrTail)
    )
      throw Object.assign(
        new Error(
          'Stage "' + spec.name + '" stopped before retaining its receipt: ' +
            stageStderrEnd(stderr, stderr_truncated, stderrTail),
        ),
        { code: "STAGE_RECEIPT_MISSING" },
      );
    if (rawRunner)
      requireValue(
        rawRunner.commands[index].status === status ||
          (status === "BLOCKED" &&
            receipt?.status === "BLOCKED" &&
            rawRunner.commands[index].exit_code === 125),
        "Conductor and retained stage decision disagree",
      );
    commands.push({
      ...spec,
      index,
      status,
      exit_code: receipt?.exit_code ?? null,
      stdout,
      stderr,
      stdout_truncated,
      stderr_truncated,
      stdout_path,
      stderr_path,
      stdout_sha256: await logDigest(stdout_path),
      stderr_sha256: await logDigest(stderr_path),
      ...(index > 0 && index < specs.length - 1
        ? {
            testCounts: testCounts(stdout, stdoutTail, stderr, stderrTail),
          }
        : {}),
      ...(condition ? { condition } : {}),
      ...(receipt?.error ? { error: receipt.error } : {}),
    });
    receipts.push(receipt);
    conditionReceipts.push(proof);
    if (status !== "PASSED") break;
  }
  return { commands, receipts, conditionReceipts, directory };
}

export async function commandResults(plan, rawRunner) {
  const specs = plan.workflow.request.commands;
  const attempted = rawRunner
    ? Math.min(rawRunner.commands.length, specs.length)
    : specs.length;
  const { commands, receipts, conditionReceipts, directory } =
    await stageResults(plan, attempted, rawRunner);
  const status =
    commands.length === specs.length &&
    commands.every((c) => c.status === "PASSED")
      ? "PASSED"
      : (commands.at(-1)?.status ?? "BLOCKED");
  const observed = {
    schema: "pi.command-results/v1",
    status,
    commands,
    receipts,
    conditionReceipts,
    output_directory: directory,
    phase:
      status === "PASSED"
        ? "completed"
        : commands.length
          ? "commands"
          : "output",
    ...(status !== "PASSED" && commands.length
      ? {
          failed_command_index: commands.length - 1,
          error: "Verification command did not complete successfully",
        }
      : {}),
  };
  const toolOutputs = {};
  const execution = await toolOutput(
    plan.workflow.request,
    observed,
    commands[0],
  );
  if (execution !== undefined) toolOutputs.execution = execution;
  if (commands.length === specs.length) {
    const review = await toolOutput(
      plan.workflow.request,
      observed,
      commands.at(-1),
    );
    if (review !== undefined) toolOutputs.review = review;
  }
  return normalizeWorkflow(
    plan.workflow.request,
    observed,
    toolOutputs,
    exit(status),
    "pi.command-results/v1",
    plan.workflow.inputs.execution.operations.length,
  );
}

async function existingProof(plan) {
  const candidates = (await taskReceipts(plan.repository, plan.args.task)).filter(
    ({ record }) =>
      record.startedReference === plan.startedReference &&
      record.result.status === "PASSED",
  );
  requireValue(
    candidates.length <= 1,
    "Ambiguous verification receipts for delivery",
  );
  return candidates[0];
}

// Scaffold usage from the commit child process; absent or malformed means unknown.
function finalizationTelemetry(committed) {
  const usage = committed?.telemetry?.scaffold_cli;
  return Number.isFinite(usage?.calls) && Number.isFinite(usage?.totalMs)
    ? { telemetry: { finalization_scaffold_cli: { calls: usage.calls, totalMs: usage.totalMs } } }
    : {};
}

export async function sealVerification(plan) {
  const sealClock = stopwatch();
  await requireFeatureAuthorization(plan.args, { directory: plan.repository });
  const lockPath = path.join(
    plan.workflow.request.output_directory,
    "terminal.lock",
  );
  const lock = await open(lockPath, "wx", 0o600);
  try {
    const previous = await existingProof(plan);
    if (previous) {
      await authenticateTaskEvidence(
        plan.repository,
        previous.reference,
        plan.args.task,
      );
      return previous;
    }
    await assertLatestAttempt(
      plan.repository,
      plan.startedReference,
      plan.args.task,
      plan.attempt,
    );
    const conductor = await commandResults(plan);
    const verified = result(conductor.status, conductor.phase.toUpperCase(), {
      repository: plan.repository,
      conductor,
    });
    const after = await snapshot(plan.repository);
    const unmet = verificationFailure(verified, plan.args, {
      noDelta: taskHasNoDelta(plan.repository, plan.args.baseRef, after.tree),
    });
    requireValue(
      unmet === null,
      "Executor, checks and completed APPROVED review are required before commit: " + unmet,
    );
    const reviewSnapshot = JSON.parse(
      await readFile(plan.boundaryPath, "utf8"),
    );
    requireValue(
      after.head === plan.before.head &&
        reviewSnapshot.head === after.head &&
        reviewSnapshot.tree === after.tree &&
        reviewSnapshot.digest === after.digest &&
        !reviewSnapshot.bookkeepingVisible,
      "Source/index changed during review; commit prohibited",
    );
    const expectedReview = taskReviewHandoff(plan, conductor.runner, reviewSnapshot);
    requireValue(
      equal(conductor.runner.receipts.at(-1).handoff, expectedReview.identity),
      "Review did not receive the authenticated check evidence",
    );
    // Retain the actual process-receipt prefix, not a fabricated completed
    // Conductor response. The enclosing runner is still executing its final command.
    const response = {
      code: 0,
      stdout: JSON.stringify(conductor.runner),
      stderr: "",
    };
    // Additive telemetry in its own top-level field; authenticators compare
    // named fields only, so older receipts without it remain valid.
    const outputDirectory = plan.workflow.request.output_directory;
    const timings = taskTimings({
      stages: await readStageTimings(
        outputDirectory,
        plan.workflow.request.commands,
        plan.workflow.request.commands.length,
      ),
      ledgerEvents: await ledgerEventCount(
        path.join(outputDirectory, "review-ledger.jsonl"),
      ),
      sealPrepMs: sealClock.elapsed(),
      attempt: plan.attempt,
    });
    const record = {
      repository: plan.repository,
      ...(plan.featureInstanceId ? { featureInstanceId: plan.featureInstanceId } : {}),
      timings,
      task: plan.args.task,
      attempt: plan.attempt,
      args: plan.args,
      before: plan.before,
      after,
      startedReference: plan.startedReference,
      workflow: plan.workflow,
      request: plan.workflow.request,
      response,
      reviewSnapshot,
      result: verified,
      producer: "pi.command-receipts/v2",
      deliveryRequest: plan.deliveryRequest,
      // Additive: how the review's requirement ids were matched to canonical ids (empty when all exact).
      requirementNormalisations: requirementNormalisations(plan.args.deliveryContext, conductor.review),
    };
    const reference = await retainAttempt(plan.repository, record);
    await writeFile(
      path.join(plan.workflow.request.output_directory, "verified.json"),
      JSON.stringify({ reference }),
      { flag: "wx", mode: 0o600 },
    );
    return { reference, record };
  } finally {
    await lock.close();
    await rm(lockPath);
  }
}

export async function runPipeline(meta, feature, context, options = {}) {
  const instanceId = feature?.workflow?.instance_id;
  const root = meta.workflow.request.output_directory;
  const plan = {
    schema: "pi.delivery-plan/v1",
    ...meta,
    ...(instanceId ? { featureInstanceId: instanceId } : {}),
    feature: {
      branch: feature.branch,
      original_baseline: feature.original_baseline,
    },
    stages: [],
  };
  const commands = [];
  const planPath = path.join(root, "delivery.json");
  const reused = await reusePlan(meta.repository, meta.args, meta.before);
  for (const [index, command] of meta.workflow.request.commands.entries()) {
    const file = path.join(root, `${index}.stage.json`);
    const stage = {
      index,
      repository: meta.repository,
      command,
      ...(index === meta.workflow.request.commands.length - 1
        ? { reviewPlan: planPath }
        : index > 0
          ? { captureSource: true }
          : {}),
      ...(reused && index > 0 && index <= reused.count
        ? {
            reuse: {
              ...reused,
              index,
              boundaryPath: meta.boundaryPath,
              last: index === reused.count,
            },
          }
        : {}),
      receipt: path.join(root, `${index}.receipt.json`),
      ...(command.success_condition
        ? { conditionReceipt: path.join(root, `${index}.condition.json`) }
        : {}),
    };
    plan.stages.push(stage);
    await writeFile(file, JSON.stringify(stage), { mode: 0o600, flag: "wx" });
    commands.push({
      name: command.name,
      program: process.execPath,
      args: [
        fileURLToPath(new URL("./command-stage.mjs", import.meta.url)),
        file,
      ],
      ...(command.success_condition
        ? {
            success_condition: {
              program: process.execPath,
              args: [
                fileURLToPath(
                  new URL("./condition-stage.mjs", import.meta.url),
                ),
                file,
              ],
            },
          }
        : {}),
    });
  }
  commands.push({
    name: "git commit verified task",
    program: process.execPath,
    args: [
      fileURLToPath(new URL("./commit-task.mjs", import.meta.url)),
      planPath,
    ],
  });
  plan.deliveryRequest = { ...meta.workflow.request, commands };
  await writeFile(planPath, JSON.stringify(plan), { flag: "wx", mode: 0o600 });
  await writeFile(
    path.join(root, "request.json"),
    JSON.stringify(plan.deliveryRequest),
    { flag: "wx", mode: 0o600 },
  );
  let response, runner, problem, problemCode;
  try {
    response = await (
      options.invokeConductor ??
      ((body, timeoutMs) =>
        runConductor(body, {
          cwd: meta.repository,
          signal: context.abort,
          timeoutMs,
        }))
    )(
      JSON.stringify(plan.deliveryRequest),
      meta.args.workflowTimeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    await writeFile(
      path.join(root, "response.json"),
      JSON.stringify(response),
      { flag: "wx", mode: 0o600 },
    );
    runner = JSON.parse(response.stdout);
    validateRunner(plan.deliveryRequest, runner, response.code);
  } catch (error) {
    problem = error.message;
    problemCode = error.code;
  }
  // The in-list sealer may still be running after coordinator timeout. Never
  // write a competing terminal receipt while it owns this attempt's claim.
  const lockPath = path.join(root, "terminal.lock");
  let terminal;
  try {
    terminal = await open(lockPath, "wx", 0o600);
    await terminal.writeFile(lockBody());
  } catch (error) {
    return result("BLOCKED", "EVIDENCE", {
      reason: "TERMINAL_RECEIPT_PENDING",
      message: error.message,
      deliveryDirectory: root,
      evidence: {
        reference: meta.startedReference,
        task: meta.args.task,
        attempt: meta.attempt,
      },
      recovery:
        "Inspect latest retained evidence and Git; a commit may still be running. Never replay the command list.",
    });
  }
  try {
    const sealed = await existingProof(plan);
    if (sealed) {
      await authenticateTaskEvidence(
        meta.repository,
        sealed.reference,
        meta.args.task,
      );
      const evidence = {
        reference: sealed.reference,
        task: meta.args.task,
        attempt: meta.attempt,
      };
      let checkpoint;
      try {
        const committed =
          runner?.commands.length === plan.deliveryRequest.commands.length
            ? JSON.parse(
                await toolOutput(
                  plan.deliveryRequest,
                  runner,
                  runner.commands.at(-1),
                ),
              )
            : null;
        requireValue(
          !problem && runner?.status === "PASSED",
          committed?.message ??
            problem ??
            runner?.error ??
            "Commit command failed",
        );
        checkpoint = committed.checkpoint;
        requireValue(
          committed.schema === "pi.task-finalization/v1" &&
            committed.ok &&
            checkpoint?.ok &&
            checkpoint.evidenceRef === sealed.reference &&
            checkpoint.tree === sealed.record.after.tree &&
            checkpoint.featureId === meta.args.task.featureId &&
            checkpoint.taskId === meta.args.task.taskId &&
            checkpoint.designRef === meta.args.task.designRef &&
            checkpoint.branch === feature.branch &&
            checkpoint.nextBaseRef === checkpoint.commit &&
            git(meta.repository, ["rev-parse", "HEAD"]) === checkpoint.commit &&
            git(meta.repository, ["rev-parse", "HEAD^{tree}"]) ===
              sealed.record.after.tree &&
            git(meta.repository, ["symbolic-ref", "--short", "HEAD"]) ===
              feature.branch &&
            (await snapshot(meta.repository)).clean,
          "Missing authenticated commit result",
        );
        return {
          ...sealed.record.result,
          stage: "COMMITTED",
          implementationStatus: "PASSED",
          evidence,
          checkpoint: { ...checkpoint, finalizationDirectory: root },
          nextBaseRef: checkpoint.nextBaseRef,
          ...finalizationTelemetry(committed),
        };
      } catch (error) {
        return {
          ...sealed.record.result,
          status: "BLOCKED",
          stage: "CHECKPOINT",
          implementationStatus: "PASSED",
          evidence,
          reason: "FINALIZATION_BLOCKED",
          message: error.message,
          checkpoint: {
            ok: false,
            finalizationDirectory: root,
            stdout_path: runner?.commands.at(-1)?.stdout_path,
            stderr_path: runner?.commands.at(-1)?.stderr_path,
          },
          recovery:
            "Use checkpoint_verified_task with the retained receipt; never reapply operations.",
        };
      }
    }
    let outcome;
    try {
      requireValue(!problem && runner, problem ?? "Missing Conductor result");
      const conductor = await commandResults(plan, runner);
      outcome = result(conductor.status, conductor.phase.toUpperCase(), {
        repository: meta.repository,
        conductor,
      });
      // If the final command failed before sealing evidence, never infer approval
      // merely from a passed prefix. Its source/receipt gate must also succeed.
      if (outcome.status === "PASSED") {
        // Name the gate's own reason (for example a requirement the review did not verify) when the same
        // verification rule the commit stage applies explains the refusal; otherwise report the runner error.
        let unmet = null;
        try {
          unmet = verificationOutcome(outcome, plan.args, {
            noDelta: taskHasNoDelta(plan.repository, plan.args.baseRef, (await snapshot(plan.repository)).tree),
          });
        } catch {}
        // A required requirement the review left unassessed or unresolved is named as such, not as a commit failure.
        outcome = unmet?.reason
          ? result("BLOCKED", "EVIDENCE", { reason: unmet.reason, message: unmet.message, requirements: unmet.ids,
            requirementDetail: { unresolved: unmet.unresolved, unassessed: unmet.unassessed }, conductor })
          : result("BLOCKED", "EVIDENCE", {
            reason: "COMMIT_GATE_FAILED",
            message: unmet
              ? "The commit gate refused the reviewed result: " + unmet.message
              : runner.error ?? "Commit verification receipt was not retained",
            conductor,
          });
      } else if (outcome.status === "BLOCKED" && !outcome.reason) {
        // A review.request/v2 review that stopped without answering required requirements (SA-701.1.4).
        const block = requirementBlock(conductor.review, plan.args);
        if (block) outcome = { ...outcome, reason: block.reason, message: block.message, requirements: block.ids,
          requirementDetail: { unresolved: block.unresolved, unassessed: block.unassessed } };
      }
    } catch (error) {
      outcome = result("BLOCKED", "CONDUCTOR", {
        reason: ["WORKFLOW_TIMEOUT", "OUTPUT_LIMIT", "CANCELLED"].includes(
          problemCode,
        )
          ? "RESOURCE_PAUSED"
          : ["CHECK_MODIFIED_SOURCE", "STAGE_RECEIPT_MISSING"].includes(error.code)
            ? error.code
            : "PROTOCOL_MISMATCH",
        message: error.message,
      });
    }
    const after = await snapshot(meta.repository);
    if (after.head !== meta.before.head)
      outcome = result("BLOCKED", "EVIDENCE", {
        reason: "HEAD_CHANGED",
        actualResult: outcome,
      });
    const reference = await retainAttempt(meta.repository, {
      repository: meta.repository,
      ...(plan.featureInstanceId ? { featureInstanceId: plan.featureInstanceId } : {}),
      task: meta.args.task,
      args: meta.args,
      before: meta.before,
      after,
      attempt: meta.attempt,
      startedReference: meta.startedReference,
      request: meta.workflow.request,
      workflow: meta.workflow,
      deliveryRequest: plan.deliveryRequest,
      response: response ?? null,
      reviewSnapshot: await readFile(meta.boundaryPath, "utf8")
        .then(JSON.parse)
        .catch(() => null),
      result: outcome,
      requirementNormalisations: requirementNormalisations(meta.args.deliveryContext,
        (outcome.conductor ?? outcome.actualResult?.conductor)?.review),
    });
    // A small stable file: the continuation handle survives even when the tool result is large or lost.
    await writeFile(
      path.join(root, "continuation.json"),
      JSON.stringify({ schema: "pi.continuation/v1", previousAttempt: reference, attempt: meta.attempt,
        status: outcome.status, input: '{"operations":[]}' }, null, 2),
    ).catch(() => {});
    return {
      ...outcome,
      evidence: { reference, task: meta.args.task, attempt: meta.attempt },
    };
  } finally {
    await terminal.close();
    await rm(lockPath);
  }
}
