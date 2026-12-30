import { authenticateIssueMutation } from "../../src/lib/verification/issue-mutation.mjs";
import { runReviewedDelivery } from "../../src/reviewed-delivery.mjs";
import { inspectDelivery } from "../../src/delivery.mjs";
import { reviewFeature } from "../../src/independent-review.mjs";
import { authorizedFeatureChecks } from "../../src/tools/feature-validation/tools.mjs";
import { retainedDecisions } from "../../src/lib/evidence/operator-decisions.mjs";
import { createValidator, deliveryTools } from "../../src/registry.mjs";
import { createInvoker } from "../../src/lib/host/invocation.mjs";

import { hydrateContinuation } from "../../src/tools/execute-and-review/adapter.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  writeFile,
  readFile,
  chmod,
  rm,
  readdir,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { failureEnvelope } from "../../src/lib/failure/report.mjs";
import { stageStderrEnd } from "../../src/tools/execute-and-review/pipeline.mjs";
import { executeAndCheckpoint } from "../../src/tools/execute-and-review/delivery.mjs";
import { finalizeVerifiedTask } from "../../src/tools/execution-recovery/checkpoint-recovery.mjs";
import { invoke } from "../../src/lib/conductor/client.mjs";
import { scaffoldTasks } from "../../src/tools/scaffold/adapter.mjs";
import { designReference } from "../../src/lib/scaffold/contracts.mjs";
import {
  approveFeatureDirection,
  featureAuthorized,
} from "../../src/tools/scaffold/feature-authorization.mjs";
import { validateFeature } from "../../src/tools/feature-validation/feature.mjs";
import { issueDesignRequirements, issueRequirements } from "../../src/lib/scaffold/contracts.mjs";
import { digest, readEvidence, retainEvidence, readFeatureEvidence } from "../../src/lib/evidence/store.mjs";
import { authenticateTaskEvidence } from "../../src/lib/verification/task-evidence.mjs";
import { requirementBinding } from "../../src/lib/verification/requirements.mjs";
import { plannedRequirementEvidence } from "../../src/tools/checkpoint/requirement-evidence.mjs";
import { conductorFixture, executorFixture, reviewFixture } from "../helpers/conductor-executables.mjs";
import { approveGraph } from "../helpers/issue-plan.mjs";
import {
  inspectIssueAttempt,
  prepareIssueHandoff,
} from "../../src/tools/execution-recovery/issue-context.mjs";
import { suspendIssue, resumeIssue } from "../../src/tools/execution-recovery/issue-recovery.mjs";
import { authenticateAttemptChain } from "../../src/lib/verification/attempt-chain.mjs";

const integration = {
  skip:
    process.platform === "win32" || !process.env.SCAFFOLD_SOURCE
      ? "Requires real Scaffold and POSIX executable fixtures"
      : false,
};

async function fixture(t, { requirements: featureRequirements = [{ id: "R1", text: "Source says after" }] } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "pi-auto-commit-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  await writeFile(path.join(directory, ".gitignore"), ".scaffold/\n");
  await writeFile(path.join(directory, "source.txt"), "before");
  git("add", ".");
  git("commit", "-qm", "baseline");
  git("switch", "-qc", "feature/automatic");
  const base = git("rev-parse", "HEAD");
  const bin = path.join(directory, ".git", "bin");
  await import("node:fs/promises").then((fs) => fs.mkdir(bin));
  for (const [name, source] of [
    ["conductor", conductorFixture],
    ["executor", executorFixture],
    ["review-cli", reviewFixture],
  ]) {
    await writeFile(path.join(bin, name), "#!/usr/bin/env node\n" + source);
    await chmod(path.join(bin, name), 0o755);
  }
  await writeFile(
    path.join(bin, "scaffold"),
    "#!/usr/bin/env python3\nimport sys,os\n" +
      'if os.environ.get("FAIL_SCAFFOLD_COMPLETE") and sys.argv[1:3] == ["issue", "complete"]: sys.exit(9)\n' +
      // Fail the Nth evidence-record call (counted across processes in a file), to interrupt a partial write.
      'if os.environ.get("FAIL_SCAFFOLD_EVIDENCE_AT") and sys.argv[1:3] == ["internal", "evidence-record"]:\n' +
      '    p = os.environ["FAIL_SCAFFOLD_EVIDENCE_COUNTER"]\n' +
      '    n = (int(open(p).read()) if os.path.exists(p) else 0) + 1\n' +
      '    open(p, "w").write(str(n))\n' +
      '    if n == int(os.environ["FAIL_SCAFFOLD_EVIDENCE_AT"]): sys.exit(9)\n' +
      "sys.path.insert(0, " +
      JSON.stringify(path.join(process.env.SCAFFOLD_SOURCE, "src")) +
      ")\nfrom scaffold_cli.cli import main\nmain()\n",
  );
  await chmod(path.join(bin, "scaffold"), 0o755);
  const saved = Object.fromEntries(
    [
      "PATH",
      "CONDUCTOR_BIN",
      "EXECUTOR_BIN",
      "REVIEW_CLI_BIN",
      "REVIEW_FIXTURE_STATUS",
      "REVIEW_FIXTURE_REASON",
      "EXPECTED_REVIEW_REQUIREMENTS",
      "REVIEW_FIXTURE_LOCK",
      "REVIEW_FIXTURE_DRIFT",
      "REVIEW_FIXTURE_MALFORMED",
      "REVIEW_FIXTURE_TAMPER",
      "REVIEW_FIXTURE_TERMINAL_LOCK",
      "REVIEW_FIXTURE_REQUIRE_CHECK_EVIDENCE",
      "REVIEW_FIXTURE_REQUIREMENT_DISPOSITION",
      "REVIEW_FIXTURE_SKIP_REQUIREMENTS",
      "REVIEW_FIXTURE_REQUIREMENT_ID",
      "REVIEW_FIXTURE_REQUIREMENT_EVIDENCE",
      "REVIEW_FIXTURE_UNANSWERED",
      "REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS",
      "REVIEW_FIXTURE_OBLIGATIONS_ONLY",
      "REVIEW_FIXTURE_REVIEW_ID",
      "REVIEW_FIXTURE_REQUEST_LOG",
      "REVIEW_FIXTURE_V2_GATE",
      "REVIEW_FIXTURE_SPELL",
      "REVIEW_FIXTURE_CHECKPOINT",
    ].map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, {
    PATH: bin + path.delimiter + process.env.PATH,
    CONDUCTOR_BIN:
      process.env.CONDUCTOR_TEST_BIN ?? path.join(bin, "conductor"),
    EXECUTOR_BIN: path.join(bin, "executor"),
    REVIEW_CLI_BIN: path.join(bin, "review-cli"),
    REVIEW_FIXTURE_STATUS: "APPROVED",
  });
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const context = { directory };
  const call = async (operation, rest = {}) => {
    const response = await scaffoldTasks(
      { operation, feature_id: "F", ...rest },
      context, { authorizeIssueMutation: authenticateIssueMutation },
    );
    assert.equal(response.ok, true, JSON.stringify(response));
    return response.data;
  };
  const design = "Approved automatic local task delivery";
  await call("init", {
    payload: {
      id: "F",
      title: "Automatic commit",
      objective: "Deliver a reviewed change",
      requirements: featureRequirements,
      context: design,
      design_ref: designReference(design),
      baseline: base,
      branch: "feature/automatic",
    },
  });
  await approveGraph(call);
  let confirmations = 0;
  const approval = await approveFeatureDirection({ featureId: "F" }, context, {
    confirm: async () => {
      confirmations++;
      return true;
    },
  });
  assert.equal(approval.ok, true, JSON.stringify(approval));
  await call("start", { task_id: "F" });
  const task = (await call("list")).feature.tasks.F;
  const requirements =
    task.acceptance_criteria.join("\n") + issueDesignRequirements(task);
  process.env.EXPECTED_REVIEW_REQUIREMENTS = requirements;
  const args = {
    task: { featureId: "F", taskId: "F", designRef: designReference(design) },
    baseRef: base,
    requirements,
    checkpoint: { defaultBranch: "main", protectedBranches: [] },
    input: JSON.stringify({
      operations: [
        {
          type: "edit_file",
          path: "source.txt",
          edits: [{ oldText: "before", newText: "after" }],
        },
      ],
    }),
    checks: [
      {
        name: "targeted regression",
        command: [
          process.execPath,
          "-e",
          'require("fs").appendFileSync(".git/trace", "check\\n");console.log("3 tests passed")',
        ],
      },
    ],
  };
  const finalizeArgs = (result) => ({
    task: args.task,
    evidenceRef: result.evidence.reference,
    featureBaseRef: base,
    branch: "feature/automatic",
    defaultBranch: "main",
    protectedBranches: [],
  });
  const finalCommand = (body) =>
    invoke(process.env.CONDUCTOR_BIN, ["run", "--request", "-"], {
      cwd: directory,
      input: body,
    });
  return {
    directory,
    git,
    base,
    args,
    context,
    call,
    finalizeArgs,
    finalCommand,
    confirmations: () => confirmations,
  };
}

test(
  "successful review automatically completes the task and runs a verified commit command",
  integration,
  async (t) => {
    const f = await fixture(t);
    const issue = (await f.call("list")).feature.tasks.F;
    const expected = issueRequirements(issue, "");
    process.env.EXPECTED_REVIEW_REQUIREMENTS = expected;
    f.args.requirements = "";
    process.env.REVIEW_FIXTURE_REQUIRE_CHECK_EVIDENCE = "1";
    const cargo = path.join(f.directory, ".git/bin/cargo");
    await writeFile(
      cargo,
      [
        "#!/usr/bin/env node",
        'if (process.argv.slice(2).join(" ") !== "test --test targeted_regression") process.exit(2);',
        'require("fs").appendFileSync(".git/trace", "check\\n");',
        'console.log("secret fixture output");',
        'console.log("x".repeat(100000));',
        'console.log("test result: ok. 5 passed; 0 failed; 0 ignored");',
      ].join("\n"),
      { mode: 0o755 },
    );
    f.args.checks[0].command = [
      "cargo",
      "test",
      "--test",
      "targeted_regression",
    ];
    let calls = 0;
    const result = await executeAndCheckpoint(f.args, f.context, {
      invokeConductor: (body) => {
        calls++;
        return f.finalCommand(body);
      },
    });
    assert.equal(
      calls,
      1,
      "all stages including Git commit must use ONE Conductor call",
    );
    assert.equal(result.status, "PASSED", JSON.stringify(result));
    assert.equal(result.stage, "COMMITTED");
    assert.equal(result.implementationStatus, "PASSED");
    assert.equal(result.nextBaseRef, f.git("rev-parse", "HEAD"));
    assert.equal(f.git("rev-list", "--count", f.base + "..HEAD"), "1");
    assert.equal(f.git("status", "--porcelain"), "");
    const task = (await f.call("list")).feature.tasks.F;
    assert.equal(task.status, "completed");
    assert.equal(task.checkpoint.commit, result.nextBaseRef);
    const record = await readEvidence(f.directory, result.evidence.reference);
    assert.ok(record.args.requirements.includes(expected));
    assert.equal(record.after.head, f.base);
    assert.equal(record.result.status, "PASSED");
    assert.equal(f.git("rev-parse", "HEAD^{tree}"), record.after.tree);
    const root = result.checkpoint.finalizationDirectory;
    // A review.request/v2 handoff carries the criteria and check evidence inline as its context.
    const handed = JSON.parse(await readFile(path.join(root, "review-evidence.json"), "utf8"));
    assert.equal(handed.schema, "review.request/v2");
    assert.ok(!("requirements" in handed));
    const evidence = JSON.parse(handed.context.trimEnd().split("\n").at(-1));
    assert.equal(evidence.tree, record.after.tree);
    assert.deepEqual(evidence.checks[0].command, f.args.checks[0].command);
    assert.ok(
      evidence.checks[0].testCounts.includes("5 passed"),
      "summary survives truncated stdout",
    );
    assert.equal(
      await readFile(path.join(f.directory, ".git/trace"), "utf8"),
      "executor\ncheck\nreview\n",
    );
    const request = JSON.parse(
      await readFile(path.join(root, "request.json"), "utf8"),
    );
    assert.deepEqual(
      request.commands.map((c) => c.name),
      ["executor", "targeted regression", "review", "git commit verified task"],
    );
    assert.match(request.commands.at(-1).args[0], /commit-task\.mjs$/);
    const full = JSON.parse(
      await readFile(
        path.join(result.checkpoint.finalizationDirectory, "response.json"),
        "utf8",
      ),
    );
    assert.equal(
      JSON.parse(full.stdout).commands.at(-1).name,
      "git commit verified task",
    );
    assert.equal(
      record.response && JSON.parse(record.response.stdout).schema,
      "pi.command-results/v1",
    );
    assert.match(f.git("show", "-s", "--format=%B"), /Pi-Checkpoint: F/);
    assert.equal(f.confirmations(), 1);
    // Automatic task commits still feed the mandatory cumulative feature gate.
    process.env.EXPECTED_REVIEW_REQUIREMENTS = "*";
    const featureArgs = {
      featureId: "F",
      designRef: f.args.task.designRef,
      branch: "feature/automatic",
      featureBaseRef: f.base,
      headRef: result.nextBaseRef,
      buildCommand: [process.execPath, "-e", 'console.log("build passed")'],
      testCommand: [process.execPath, "-e", 'console.log("3 tests passed")'],
      testSuccessPattern: "3 tests passed",
    };
    const validation = await validateFeature(featureArgs, f.context, {
      authorize: () => featureAuthorized(featureArgs, f.context),
    });
    assert.equal(validation.status, "PASSED", JSON.stringify(validation));
    assert.equal(f.git("rev-list", "--count", f.base + "..HEAD"), "1");
  },
);

test(
  "BLOCKED missing executable repairs forward with empty operations and authenticated commit",
  integration,
  async (t) => {
    const f = await fixture(t);
    f.args.checks = [
      {
        name: "environment check",
        command: [process.execPath, "-e", 'console.log("environment ready")'],
      },
      ...f.args.checks,
    ];
    const broken = {
      ...f.args,
      checks: [
        { ...f.args.checks[0], command: ["pi-test-missing-shell-ENOENT"] },
        f.args.checks[1],
      ],
    };
    const first = await executeAndCheckpoint(broken, f.context);
    assert.equal(first.status, "BLOCKED", JSON.stringify(first));
    assert.equal(
      await readFile(path.join(f.directory, "source.txt"), "utf8"),
      "after",
    );
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    const recovered = await inspectIssueAttempt(
      { reference: first.evidence.reference },
      f.context,
    );
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    assert.equal(recovered.matches_source, true);
    const correction = {
      ...recovered.continuation,
      input: '{"operations":[]}',
      checks: f.args.checks,
    };
    const noReason = await executeAndCheckpoint(correction, f.context);
    assert.equal(noReason.status, "BLOCKED");
    assert.match(noReason.message, /repair_check/);
    assert.equal(
      noReason.evidence,
      undefined,
      "invalid repairs do not consume an attempt",
    );
    const reason =
      "Missing shell executable; invoke the same targeted regression directly with Node, preserving coverage";
    process.env.EXPECTED_REVIEW_REQUIREMENTS = "*";
    const delivered = await executeAndCheckpoint(
      { ...correction, contextUpdates: [{ kind: "repair_check", checkId: "environment check", command: f.args.checks[0].command, reason }] },
      f.context,
    );
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    assert.equal(delivered.stage, "COMMITTED");
    assert.equal(delivered.evidence.attempt, 2);
    assert.equal(f.confirmations(), 1);
    const record = await authenticateTaskEvidence(
      f.directory,
      delivered.evidence.reference,
      f.args.task,
    );
    assert.ok(record.args.requirements.includes(f.args.requirements));
    assert.equal(record.args.baseRef, f.base);
    assert.equal(record.args.previousAttempt, first.evidence.reference);
    assert.match(
      record.workflow.inputs.requirements,
      /Missing shell executable/,
    );
    assert.match(
      record.workflow.inputs.requirements,
      /Current verification plan/,
    );
    const chain = await authenticateAttemptChain(
      f.directory,
      delivered.evidence.reference,
      f.args.task,
    );
    assert.deepEqual(
      chain.records.map((r) => r.attempt),
      [1, 2],
    );
    assert.deepEqual(JSON.parse(record.args.input).operations, []);
    assert.equal(f.git("rev-list", "--count", f.base + "..HEAD"), "1");
    const unaudited = structuredClone(record);
    unaudited.args.contextUpdates = [];
    const unauditedRef = await retainEvidence(f.directory, unaudited);
    await assert.rejects(
      authenticateAttemptChain(f.directory, unauditedRef, f.args.task),
      /Invalid correction receipt chain/,
    );
  },
);

test(
  "failed test patches current source with unchanged checks after lifecycle retry",
  integration,
  async (t) => {
    const f = await fixture(t);
    const checks = [
      {
        name: "source regression",
        command: [
          process.execPath,
          "-e",
          'require("node:assert/strict").equal(require("fs").readFileSync("source.txt","utf8"),"corrected");console.log("1 test passed")',
        ],
      },
    ];
    const first = await executeAndCheckpoint({ ...f.args, checks }, f.context);
    assert.equal(first.status, "NEEDS_DESIGN", JSON.stringify(first));
    await f.call("fail", {
      task_id: "F",
      reason: "Regression assertion failed; retain implementation and receipt",
    });
    await f.call("retry", {
      task_id: "F",
      reason: "Correct current source using retained attempt one",
    });
    await f.call("start", { task_id: "F" });
    const latest = await inspectIssueAttempt(
      { reference: first.evidence.reference },
      f.context,
    );
    const input = JSON.stringify({
      operations: [
        {
          type: "edit_file",
          path: "source.txt",
          edits: [{ oldText: "after", newText: "corrected" }],
        },
      ],
    });
    await writeFile(
      path.join(f.directory, "unrelated.txt"),
      "unretained change",
    );
    const drift = await executeAndCheckpoint(
      { ...latest.continuation, input },
      f.context,
    );
    assert.equal(drift.status, "BLOCKED");
    assert.match(drift.message, /source\/index or HEAD/);
    await rm(path.join(f.directory, "unrelated.txt"));
    f.git("add", "source.txt");
    const staged = await executeAndCheckpoint(
      { ...latest.continuation, input },
      f.context,
    );
    assert.equal(staged.status, "BLOCKED");
    assert.match(staged.message, /source\/index or HEAD/);
    f.git("restore", "--staged", "source.txt");
    process.env.REVIEW_FIXTURE_REQUIRE_CHECK_EVIDENCE = "1";
    const delivered = await executeAndCheckpoint(
      { ...latest.continuation, input },
      f.context,
    );
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    assert.equal(delivered.evidence.attempt, 2);
    assert.equal(
      await readFile(path.join(f.directory, "source.txt"), "utf8"),
      "corrected",
    );
    const record = await authenticateTaskEvidence(
      f.directory,
      delivered.evidence.reference,
      f.args.task,
    );
    assert.deepEqual(record.args.checks, checks);
    assert.equal(record.args.baseRef, f.base);
    const original = await readEvidence(f.directory, first.evidence.reference);
    assert.equal(original.result.conductor.checks[0].exit_code, 1);
    assert.equal(original.result.conductor.checks[0].status, "FAILED");
    const obligation = record.args.deliveryContext.obligations.find((o) =>
      o.id.startsWith("check-"),
    );
    assert.ok(obligation);
    assert.equal(
      obligation.status,
      "open",
      "the original failure was retained for independent assessment",
    );
    assert.match(
      record.result.conductor.review.obligation_assessments.find(
        (a) => a.obligation_id === obligation.id,
      ).evidence,
      /^Passing command receipt [a-f0-9]{64}$/,
    );
    assert.equal(record.args.previousAttempt, first.evidence.reference);
    assert.equal(f.confirmations(), 1);
    process.env.EXPECTED_REVIEW_REQUIREMENTS = "*";
    const finalArgs = {
      featureId: "F",
      designRef: f.args.task.designRef,
      branch: "feature/automatic",
      featureBaseRef: f.base,
      headRef: delivered.nextBaseRef,
      buildCommand: [
        process.execPath,
        "-e",
        'console.log("full build passed")',
      ],
      testCommand: [process.execPath, "-e", 'console.log("30 tests passed")'],
      testSuccessPattern: "30 tests passed",
    };
    const final = await validateFeature(finalArgs, f.context, {
      authorize: () => featureAuthorized(finalArgs, f.context),
    });
    assert.equal(final.status, "PASSED", JSON.stringify(final));
    assert.deepEqual(
      final.checks.map((check) => check.name),
      ["build", "test"],
    );
    // The final review assesses every canonical requirement by its stable id, and nothing else here:
    // resolved task checks are not re-proved.
    assert.deepEqual(
      final.review.obligation_assessments.map((a) => [a.obligation_id, a.disposition]),
      [["requirement:R1", "verified"]],
      "final review does not re-prove resolved task checks",
    );
  },
);

test(
  "BLOCKED review resumes from retained tree without reapplying successful operations",
  integration,
  async (t) => {
    const f = await fixture(t);
    process.env.REVIEW_FIXTURE_STATUS = "INDETERMINATE";
    const first = await executeAndCheckpoint(f.args, f.context);
    assert.equal(first.status, "BLOCKED", JSON.stringify(first));
    process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
    const latest = await inspectIssueAttempt(
      { reference: first.evidence.reference },
      f.context,
    );
    const delivered = await executeAndCheckpoint(
      {
        ...latest.continuation,
        input: '{"operations":[]}',
        reviewMaxTurns: 21,
      },
      f.context,
    );
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    assert.equal(delivered.evidence.attempt, 2);
    await authenticateTaskEvidence(
      f.directory,
      delivered.evidence.reference,
      f.args.task,
    );
    assert.equal(f.confirmations(), 1);
  },
);

test(
  "invalid workflow preparation does not consume the first task attempt",
  integration,
  async (t) => {
    const f = await fixture(t);
    const invalid = await executeAndCheckpoint(
      { ...f.args, workflowTimeoutMs: 0 },
      f.context,
      {
        invokeConductor: () =>
          assert.fail("invalid preparation must not invoke Conductor"),
      },
    );
    assert.equal(invalid.status, "BLOCKED");
    const delivered = await executeAndCheckpoint(f.args, f.context, {
      invokeConductor: (body) => f.finalCommand(body),
    });
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    assert.equal(delivered.evidence.attempt, 1);
  },
);

test(
  "a retained check condition can accept a nonzero command and authorize the same in-list commit",
  integration,
  async (t) => {
    const f = await fixture(t);
    f.args.checks = [
      {
        name: "semantic check",
        command: [
          process.execPath,
          "-e",
          'console.log("validated");process.exit(7)',
        ],
        successCondition: [
          process.execPath,
          "-e",
          'const fs=require("fs");process.exit(process.env.CONDUCTOR_COMMAND_EXIT_CODE==="7" && fs.readFileSync(process.env.CONDUCTOR_COMMAND_STDOUT_PATH,"utf8").includes("validated")?0:1)',
        ],
      },
    ];
    const result = await executeAndCheckpoint(f.args, f.context, {
      invokeConductor: (body) => f.finalCommand(body),
    });
    assert.equal(result.status, "PASSED", JSON.stringify(result));
    assert.equal(result.stage, "COMMITTED");
    const record = await readEvidence(f.directory, result.evidence.reference);
    assert.equal(record.result.conductor.checks[0].exit_code, 7);
    assert.equal(record.result.conductor.checks[0].condition.status, "PASSED");
  },
);

test(
  "a redesigned retained issue can replace a malformed Cargo evaluator without weakening the check",
  integration,
  async (t) => {
    const f = await fixture(t);
    const cargo = path.join(f.directory, ".git/bin/cargo");
    await writeFile(
      cargo,
      [
        "#!/usr/bin/env node",
        'if (process.argv.slice(2).join(" ") !== "test --test cli_integration quote_activity") process.exit(2);',
        'console.log(require("fs").readFileSync("source.txt", "utf8") === "corrected" ? "1 passed" : "0 passed; 6 filtered out");',
      ].join("\n"),
      { mode: 0o755 },
    );
    const check = {
      name: "CLI activity",
      command: ["cargo", "test", "--test", "cli_integration", "quote_activity"],
      successCondition: ["quote.created", "quote.item_added"],
    };
    const initial = await executeAndCheckpoint(
      { ...f.args, checks: [check] },
      f.context,
    );
    assert.equal(initial.status, "BLOCKED", JSON.stringify(initial));
    assert.equal(
      await readFile(path.join(f.directory, "source.txt"), "utf8"),
      "after",
    );
    const scope = {
      task: f.args.task,
      featureBaseRef: f.base,
      branch: "feature/automatic",
      defaultBranch: "main",
      protectedBranches: [],
    };
    const options = { authorize: async () => true };
    const parked = await suspendIssue(
      {
        ...scope,
        previousAttempt: initial.evidence.reference,
        reason:
          "Replace the invalid evaluator with the meaningful-test validator",
      },
      f.context,
      options,
    );
    assert.equal(parked.status, "DESIGN", JSON.stringify(parked));
    await f.call("design-record", {
      task_id: "F",
      payload: {
        summary: "Preserve existing work and correct the validator",
        verification:
          "Run the same named Cargo regression and require a positive pass count",
        approval: "Corrected verification design approved",
        disposition: "leaf",
      },
    });
    await f.call("design-finish");
    const resumed = await resumeIssue(
      { ...scope, suspensionRef: parked.suspensionRef },
      f.context,
      options,
    );
    assert.equal(resumed.status, "READY", JSON.stringify(resumed));
    await f.call("start", { task_id: "F" });
    const retry = {
      ...resumed.resume,
      checkpoint: f.args.checkpoint,
      input: '{"operations":[]}',
    };
    const repair = {
      kind: "repair_check",
      checkId: check.name,
      useMeaningfulTestEvaluator: true,
      reason:
        "The old evaluator used event labels as argv. Require a successful Cargo exit and positive test count.",
    };
    const changedCommand = await executeAndCheckpoint(
      {
        ...retry,
        contextUpdates: [repair],
        checks: [
          {
            ...check,
            command: [...check.command.slice(0, -1), "wrong_filter"],
          },
        ],
      },
      f.context,
    );
    assert.equal(changedCommand.status, "BLOCKED");
    assert.equal(changedCommand.evidence, undefined);
    const empty = await executeAndCheckpoint(
      { ...retry, contextUpdates: [repair] },
      f.context,
    );
    assert.equal(empty.evidence.attempt, 2, JSON.stringify(empty));
    assert.equal(empty.status, "NEEDS_DESIGN");
    assert.equal(empty.conductor.review, null);
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    process.env.EXPECTED_REVIEW_REQUIREMENTS = "*";
    const correction = await executeAndCheckpoint(
      {
        task: f.args.task,
        checkpoint: f.args.checkpoint,
        previousAttempt: empty.evidence.reference,
        input: JSON.stringify({
          operations: [
            {
              type: "edit_file",
              path: "source.txt",
              edits: [{ oldText: "after", newText: "corrected" }],
            },
          ],
        }),
      },
      f.context,
    );
    assert.equal(correction.status, "PASSED", JSON.stringify(correction));
    const chain = await authenticateAttemptChain(
      f.directory,
      correction.evidence.reference,
      f.args.task,
    );
    assert.deepEqual(
      chain.records.map((r) => r.attempt),
      [1, 1, 2, 3],
    );
    assert.deepEqual(chain.records[0].args.checks, [check]);
    assert.deepEqual(chain.records[2].args.checks[0].command, check.command);
    assert.match(
      chain.records[2].args.checks[0].successCondition[1],
      /meaningful-test-condition\.mjs$/,
    );
  },
);

test(
  "a passing check that changes the reviewed source cannot authorize Review",
  integration,
  async (t) => {
    const f = await fixture(t);
    f.args.checks = [
      {
        name: "mutating check",
        command: [
          process.execPath,
          "-e",
          'require("fs").writeFileSync("source.txt","mutated");console.log("1 test passed")',
        ],
      },
    ];
    const result = await executeAndCheckpoint(f.args, f.context);
    assert.equal(result.status, "BLOCKED", JSON.stringify(result));
    assert.equal(
      await readFile(path.join(f.directory, ".git/trace"), "utf8"),
      "executor\n",
    );
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
  },
);

test(
  "a check that rewrites the source is named with the read-only fix, wherever it runs in the plan",
  integration,
  async (t) => {
    const mutating = {
      name: "format",
      command: [
        process.execPath,
        "-e",
        'require("fs").appendFileSync("source.txt","reformatted\\n");console.log("formatted")',
      ],
    };
    const passing = {
      name: "tests",
      command: [process.execPath, "-e", 'console.log("3 tests passed")'],
    };
    for (const order of [[mutating, passing], [passing, mutating]]) {
      const f = await fixture(t);
      f.args.checks = order;
      const result = await executeAndCheckpoint(f.args, f.context);
      assert.equal(result.status, "BLOCKED", JSON.stringify(result));
      // Not an opaque protocol mismatch: the check that changed the tree is named, with what to do.
      assert.equal(result.reason, "CHECK_MODIFIED_SOURCE", JSON.stringify(result));
      assert.match(result.message, /"format"/);
      assert.match(result.message, /read-only|--check/i);
      assert.doesNotMatch(result.message, /disagree/);
      // Review never ran, nothing was committed, and the check's output is retained for the continuation.
      assert.equal(await readFile(path.join(f.directory, ".git/trace"), "utf8"), "executor\n");
      assert.equal(f.git("rev-parse", "HEAD"), f.base);
      assert.match(await readFile(path.join(f.directory, "source.txt"), "utf8"), /reformatted/);
      assert.ok(result.evidence?.reference, "the blocked attempt keeps its receipt");
      const envelope = failureEnvelope("execute_and_review", result);
      assert.equal(envelope.owner, "agent");
      assert.match(envelope.next.join(" "), /repair_check/);
      assert.match(envelope.next.join(" "), /previousAttempt/);
    }
  },
);

test("a long stage log is read from its end, where the stage appends its own error", () => {
  const error = "Cannot retain command receipt: Source/index changed before review";
  // Short log: the whole stderr is the evidence.
  assert.equal(stageStderrEnd("noise\n" + error + "\n", false, ""), ("noise\n" + error).slice(-600));
  assert.equal(stageStderrEnd("  " + error + "\n", false, ""), error);
  // Long log: `stderr` is only the head (earlier command output); the stage's own error is in the tail.
  const head = "earlier command output\n".repeat(900);
  const tail = "...more output\n" + error + "\n";
  const shown = stageStderrEnd(head, true, tail);
  assert.ok(shown.endsWith(error), shown);
  assert.ok(!shown.includes("earlier command output") || shown.length <= 600);
  assert.equal(stageStderrEnd("", false, ""), "");
  assert.equal(stageStderrEnd("", true, "  \n"), "");
});

test(
  "a stage that stops before retaining its receipt reports its own reason, not a protocol mismatch",
  integration,
  async (t) => {
    const f = await fixture(t);
    // The condition runs after the final check's source boundary is captured. Editing the tree here makes the
    // review stage refuse to start ("Source/index changed before review") and exit without a receipt.
    f.args.checks = [
      {
        name: "tests",
        command: [process.execPath, "-e", 'console.log("3 tests passed")'],
        successCondition: [
          process.execPath,
          "-e",
          'require("fs").appendFileSync("source.txt","edited after the boundary\\n")',
        ],
      },
    ];
    const result = await executeAndCheckpoint(f.args, f.context);
    assert.equal(result.status, "BLOCKED", JSON.stringify(result));
    assert.equal(result.reason, "STAGE_RECEIPT_MISSING", JSON.stringify(result));
    assert.match(result.message, /Source\/index changed before review/);
    assert.doesNotMatch(result.message, /disagree/);
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal(failureEnvelope("execute_and_review", result).owner, "agent");
  },
);

test(
  "a retained check condition rejects a zero-exit command before Review and commit",
  integration,
  async (t) => {
    const f = await fixture(t);
    f.args.checks = [
      {
        name: "semantic check",
        command: [process.execPath, "-e", 'console.log("tests failed")'],
        successCondition: [
          process.execPath,
          "-e",
          'const fs=require("fs");process.exit(fs.readFileSync(process.env.CONDUCTOR_COMMAND_STDOUT_PATH,"utf8").includes("failed")?1:0)',
        ],
      },
    ];
    const result = await executeAndCheckpoint(f.args, f.context, {
      invokeConductor: (body) => f.finalCommand(body),
    });
    assert.notEqual(result.stage, "COMMITTED");
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal(
      await readFile(path.join(f.directory, ".git/trace"), "utf8"),
      "executor\n",
    );
  },
);

test(
  "preparation failure after STARTED retains terminal evidence for a correction",
  integration,
  async (t) => {
    const f = await fixture(t);
    const runs = path.join(f.directory, ".git", "pi-conductor-runs");
    await symlink(path.join(f.directory, ".git"), runs);
    const blocked = await executeAndCheckpoint(f.args, f.context, {
      invokeConductor: () =>
        assert.fail("unsafe output directory must stop preparation"),
    });
    assert.equal(blocked.status, "BLOCKED");
    assert.equal(blocked.evidence?.attempt, 1);
    const record = await readEvidence(f.directory, blocked.evidence.reference);
    assert.equal(record.startedReference != null, true);
    await rm(runs);
    const corrected = await executeAndCheckpoint(
      { previousAttempt: blocked.evidence.reference, input: f.args.input },
      f.context,
      { invokeConductor: (body) => f.finalCommand(body) },
    );
    assert.equal(corrected.status, "PASSED", JSON.stringify(corrected));
    assert.equal(corrected.evidence.attempt, 2);
  },
);

test(
  "a check that changes retained review criteria or baseline prevents commit",
  integration,
  async (t) => {
    for (const kind of ["requirements", "review"])
      await t.test(kind, async (t) => {
        const f = await fixture(t);
        const mutation =
          kind === "requirements"
            ? 'fs.writeFileSync(path.join(root, "review.json"), JSON.stringify({...JSON.parse(fs.readFileSync(path.join(root, "review.json"))), context:"weakened"}))'
            : 'fs.writeFileSync(path.join(root, "review.json"), JSON.stringify({...JSON.parse(fs.readFileSync(path.join(root, "review.json"))), base_ref:"wrong"}))';
        f.args.checks = [
          {
            name: "tampering check",
            command: [
              process.execPath,
              "-e",
              'const fs=require("fs"),path=require("path");' +
                'const root=path.join(".git", "pi-conductor-runs", fs.readdirSync(path.join(".git", "pi-conductor-runs")).find(x=>x.startsWith("attempt-")));' +
                mutation,
            ],
          },
        ];
        const result = await executeAndCheckpoint(f.args, f.context, {
          invokeConductor: (body) => f.finalCommand(body),
        });
        assert.notEqual(result.stage, "COMMITTED");
        assert.equal(f.git("rev-parse", "HEAD"), f.base);
        assert.equal(
          (await f.call("list")).feature.tasks.F.status,
          "in_progress",
        );
        assert.equal(
          await readFile(path.join(f.directory, ".git/trace"), "utf8"),
          "executor\n",
        );
      });
  },
);

test(
  "failed checks, rejected review and indeterminate review never run the commit stage",
  integration,
  async (t) => {
    for (const mode of ["CHANGES_REQUESTED", "INDETERMINATE", "FAILED_CHECK"])
      await t.test(mode, async (t) => {
        const f = await fixture(t);
        process.env.REVIEW_FIXTURE_STATUS = mode;
        if (mode === "FAILED_CHECK")
          f.args.checks[0].command = [
            process.execPath,
            "-e",
            "process.exit(7)",
          ];
        const result = await executeAndCheckpoint(f.args, f.context);
        assert.equal(
          result.status,
          mode === "INDETERMINATE" ? "BLOCKED" : "NEEDS_DESIGN",
          JSON.stringify(result),
        );
        assert.equal(f.git("rev-parse", "HEAD"), f.base);
        assert.equal(
          (await f.call("list")).feature.tasks.F.status,
          "in_progress",
        );
        const record = await readEvidence(
          f.directory,
          result.evidence.reference,
        );
        const actualRunner = JSON.parse(record.response.stdout);
        assert.equal(
          actualRunner.commands.some(
            (c) => c.name === "git commit verified task",
          ),
          false,
        );
        assert.equal(
          record.deliveryRequest.commands.at(-1).name,
          "git commit verified task",
        );
      });
  },
);

test(
  "commit failure keeps successful evidence and retries without reapplying or reviewing",
  integration,
  async (t) => {
    const f = await fixture(t);
    const lock = path.join(f.directory, ".git/index.lock");
    const result = await executeAndCheckpoint(f.args, f.context, {
      invokeConductor: async (body) => {
        process.env.REVIEW_FIXTURE_LOCK = "1";
        return f.finalCommand(body);
      },
    });
    assert.equal(result.status, "BLOCKED", JSON.stringify(result));
    assert.equal(result.implementationStatus, "PASSED");
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal((await f.call("list")).feature.tasks.F.status, "completed");
    await rm(lock);
    delete process.env.REVIEW_FIXTURE_LOCK;
    const recovered = await finalizeVerifiedTask(
      f.finalizeArgs(result),
      f.context,
    );
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    assert.equal(f.git("rev-list", "--count", f.base + "..HEAD"), "1");
    assert.equal(
      await readFile(path.join(f.directory, ".git/trace"), "utf8"),
      "executor\ncheck\nreview\n",
    );
  },
);

test(
  "lost commit response recovers the same commit without duplicates",
  integration,
  async (t) => {
    const f = await fixture(t);
    const result = await executeAndCheckpoint(f.args, f.context, {
      invokeConductor: async (body) => {
        await f.finalCommand(body);
        throw new Error("Lost commit response");
      },
    });
    assert.equal(result.status, "BLOCKED");
    assert.equal(result.implementationStatus, "PASSED");
    const commit = f.git("rev-parse", "HEAD");
    assert.notEqual(commit, f.base);
    const recovered = await finalizeVerifiedTask(
      f.finalizeArgs(result),
      f.context,
    );
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.commit, commit);
    assert.equal(f.git("rev-list", "--count", f.base + "..HEAD"), "1");
  },
);

test(
  "failed completion recording can resume finalization without reapplying",
  integration,
  async (t) => {
    const f = await fixture(t);
    const previous = process.env.FAIL_SCAFFOLD_COMPLETE;
    t.after(() => {
      if (previous === undefined) delete process.env.FAIL_SCAFFOLD_COMPLETE;
      else process.env.FAIL_SCAFFOLD_COMPLETE = previous;
    });
    const result = await executeAndCheckpoint(f.args, f.context, {
      invokeConductor: async (body) => {
        process.env.FAIL_SCAFFOLD_COMPLETE = "1";
        return f.finalCommand(body);
      },
    });
    assert.equal(result.status, "BLOCKED");
    assert.equal(result.implementationStatus, "PASSED");
    assert.equal((await f.call("list")).feature.tasks.F.status, "in_progress");
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    // Requirement evidence was recorded before the refused completion; the task is not complete.
    const before = (await f.call("list")).feature.evidence;
    assert.deepEqual(before.map((e) => [e.requirement, e.role]), [["R1", "contribute"], ["R1", "verify"]]);
    delete process.env.FAIL_SCAFFOLD_COMPLETE;
    const recovered = await finalizeVerifiedTask(
      f.finalizeArgs(result),
      f.context,
    );
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    // The retry replays the identical associations: nothing is duplicated or re-asserted.
    assert.deepEqual((await f.call("list")).feature.evidence, before);
    assert.equal(f.git("rev-list", "--count", f.base + "..HEAD"), "1");
    assert.equal(
      await readFile(path.join(f.directory, ".git/trace"), "utf8"),
      "executor\ncheck\nreview\n",
    );
  },
);

test(
  "source drift before commit and missing/protected checkpoint context fail closed",
  integration,
  async (t) => {
    const f = await fixture(t);
    for (const checkpoint of [
      undefined,
      { defaultBranch: "main" },
      { defaultBranch: "main", protectedBranches: ["feature/automatic"] },
    ]) {
      const result = await executeAndCheckpoint(
        { ...f.args, checkpoint },
        f.context,
      );
      assert.equal(result.status, "BLOCKED");
      await assert.rejects(readFile(path.join(f.directory, ".git/trace")), {
        code: "ENOENT",
      });
    }
    const drift = await executeAndCheckpoint(f.args, f.context, {
      invokeConductor: async (body) => {
        process.env.REVIEW_FIXTURE_DRIFT = "1";
        return f.finalCommand(body);
      },
    });
    assert.equal(drift.status, "BLOCKED", JSON.stringify(drift));
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal((await f.call("list")).feature.tasks.F.status, "in_progress");
  },
);

// The final command may be reached after an exit-0 Review, but must still reject
// malformed JSON or tampered command receipts before any Git commit/state change.
test(
  "single-list commit gate rejects malformed Review output and tampered process receipts",
  integration,
  async (t) => {
    for (const mode of ["REVIEW_FIXTURE_MALFORMED", "REVIEW_FIXTURE_TAMPER"])
      await t.test(mode, async (t) => {
        const f = await fixture(t);
        process.env[mode] = "1";
        const result = await executeAndCheckpoint(f.args, f.context);
        assert.equal(result.status, "BLOCKED", JSON.stringify(result));
        assert.equal(f.git("rev-parse", "HEAD"), f.base);
        assert.equal(
          (await f.call("list")).feature.tasks.F.status,
          "in_progress",
        );
      });
  },
);

test(
  "an existing terminal receipt claim blocks commit without competing success/failure records",
  integration,
  async (t) => {
    const f = await fixture(t);
    process.env.REVIEW_FIXTURE_TERMINAL_LOCK = "1";
    const result = await executeAndCheckpoint(f.args, f.context);
    assert.equal(result.status, "BLOCKED", JSON.stringify(result));
    assert.equal(result.reason, "TERMINAL_RECEIPT_PENDING");
    assert.equal(result.implementationStatus, undefined);
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal((await f.call("list")).feature.tasks.F.status, "in_progress");
    const record = await readEvidence(f.directory, result.evidence.reference);
    assert.equal(record.result.stage, "STARTED");
    // Exactly one task receipt (the retained intent) exists, and no terminal attempt was recorded.
    const features = path.join(f.directory, ".scaffold", "features");
    const [instance] = await readdir(features);
    const artifacts = path.join(features, instance, "artifacts");
    const receipts = [];
    for (const name of await readdir(artifacts))
      if (JSON.parse(await readFile(path.join(artifacts, name), "utf8")).schema === "pi.task-attempt/v1") receipts.push(name);
    assert.equal(receipts.length, 1);
    assert.equal((await f.call("list")).feature.tasks.F.attempts ?? undefined, undefined);
  },
);

test(
  "review circuit preserves edited source, then environment repair reuses valid check evidence",
  integration,
  async (t) => {
    const f = await fixture(t);
    f.args.checkEnvironmentInputs = {
      files: [],
      variables: [],
      executables: [process.execPath],
    };
    process.env.REVIEW_FIXTURE_STATUS = "INDETERMINATE";
    process.env.REVIEW_FIXTURE_REASON = "NETWORK_FAILURE";
    const first = await executeAndCheckpoint(f.args, f.context);
    assert.equal(first.status, "BLOCKED", JSON.stringify(first));
    const retained = await readEvidence(f.directory, first.evidence.reference);
    assert.equal(retained.result.conductor.review.reason, "NETWORK_FAILURE");
    const paused = await executeAndCheckpoint(
      { previousAttempt: first.evidence.reference, input: '{"operations":[]}' },
      f.context,
    );
    assert.equal(
      paused.reason,
      "INFRASTRUCTURE_PAUSED",
      JSON.stringify(paused),
    );
    assert.equal(
      await readFile(path.join(f.directory, "source.txt"), "utf8"),
      "after",
    );
    // Repair the installed reviewer, a measurable environment change outside source/index.
    const reviewer = process.env.REVIEW_CLI_BIN;
    await writeFile(
      reviewer,
      (await readFile(reviewer, "utf8")) +
        "\n// repaired reviewer configuration\n",
    );
    process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
    delete process.env.REVIEW_FIXTURE_REASON;
    const handoff = await prepareIssueHandoff({ featureId: "F", taskId: "F" }, f.context);
    assert.equal(handoff.applicable, true, JSON.stringify(handoff));
    const invoke = createInvoker(deliveryTools(), { cwd: f.directory, validate: createValidator() });
    const retry = await invoke("continue_execution", { issueHandoffRef: handoff.reference, input: '{"operations":[]}' });
    const passed = JSON.parse(retry.content[0].text);
    assert.equal(passed.status, "PASSED", JSON.stringify(passed));
    assert.equal(passed.stage, "COMMITTED");
    assert.equal(passed.evidence.attempt, 2);
    const verified = await authenticateTaskEvidence(
      f.directory,
      passed.evidence.reference,
      f.args.task,
    );
    assert.equal(
      verified.result.conductor.runner.receipts[1].reusedFrom.reference,
      first.evidence.reference,
    );
    const trace = await readFile(path.join(f.directory, ".git/trace"), "utf8");
    assert.equal(
      trace.split("\n").filter((l) => l === "check").length,
      1,
      trace,
    );
    assert.equal(f.confirmations(), 1);
  },
);

test(
  "compilation failure, test failure and review finding advance to an authenticated correction and commit",
  integration,
  async (t) => {
    const f = await fixture(t);
    const validateTests = [
      process.execPath,
      new URL(
        "../../src/lib/verification/meaningful-test-condition.mjs",
        import.meta.url,
      ).pathname,
    ];
    const readModule =
      'const fs=require("fs"), vm=require("vm"), assert=require("assert/strict"); const module={exports:{}}; new vm.Script(fs.readFileSync("source.txt","utf8")).runInNewContext({module});';
    f.args.checks = [
      {
        name: "compile",
        command: [
          process.execPath,
          "-e",
          'new (require("vm").Script)(require("fs").readFileSync("source.txt","utf8"))',
        ],
      },
      {
        name: "value regression",
        command: [
          process.execPath,
          "-e",
          readModule +
            'assert.equal(module.exports.value,2);console.log("1 test passed")',
        ],
        successCondition: validateTests,
      },
    ];
    const edit = (oldText, newText) =>
      JSON.stringify({
        operations: [
          {
            type: "edit_file",
            path: "source.txt",
            edits: [{ oldText, newText }],
          },
        ],
      });
    const initial = "// after\nmodule.exports = {value: ;};";
    const compileFailed = await executeAndCheckpoint(
      { ...f.args, input: edit("before", initial) },
      f.context,
    );
    assert.equal(
      compileFailed.status,
      "NEEDS_DESIGN",
      JSON.stringify(compileFailed),
    );
    assert.equal(compileFailed.conductor.checks.length, 1);
    const testFailed = await executeAndCheckpoint(
      {
        previousAttempt: compileFailed.evidence.reference,
        input: edit("value: ;", "value: 1"),
      },
      f.context,
    );
    assert.equal(testFailed.status, "NEEDS_DESIGN", JSON.stringify(testFailed));
    assert.equal(testFailed.conductor.checks[0].status, "PASSED");
    process.env.REVIEW_FIXTURE_STATUS = "CHANGES_REQUESTED";
    const scope = { featureId: "F", taskId: "F" };
    const oldHandoff = await prepareIssueHandoff(scope, f.context);
    assert.equal(oldHandoff.applicable, true, JSON.stringify(oldHandoff));
    const finding = await executeAndCheckpoint(
      {
        previousAttempt: testFailed.evidence.reference,
        input: edit("value: 1", "value: 2"),
      },
      f.context,
    );
    assert.equal(finding.status, "NEEDS_DESIGN", JSON.stringify(finding));
    assert.equal(finding.conductor.review.status, "CHANGES_REQUESTED");
    process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
    const handoff = await prepareIssueHandoff(scope, f.context);
    assert.equal(handoff.applicable, true, JSON.stringify(handoff));
    assert.equal(handoff.handoff.attempt.consumed_attempts, 3);
    assert.equal(handoff.handoff.attempt.reference, finding.evidence.reference);
    const before = await readFile(path.join(f.directory, "source.txt"), "utf8");
    for (const [continuation, reason] of [
      [
        { previousAttempt: finding.evidence.reference.slice(0, -1) },
        "CONTINUATION_RECEIPT_MALFORMED",
      ],
      [
        { previousAttempt: "sha256:" + "f".repeat(64) },
        "CONTINUATION_RECEIPT_MISSING",
      ],
      [
        { previousAttempt: testFailed.evidence.reference },
        "CONTINUATION_RECEIPT_STALE",
      ],
      [{ issueHandoffRef: oldHandoff.reference }, "CONTINUATION_HANDOFF_STALE"],
      [
        {
          issueHandoffRef: handoff.reference,
          previousAttempt: finding.evidence.reference,
        },
        "CONTINUATION_INPUT_CONFLICT",
      ],
    ]) {
      const blocked = await executeAndCheckpoint(
        {
          task: f.args.task,
          ...continuation,
          input: edit("value: 2", "value: 9"),
        },
        f.context,
      );
      assert.equal(blocked.reason, reason, JSON.stringify(blocked));
      assert.deepEqual(blocked.recovery, {
        tool: "prepare_issue_handoff",
        ...scope,
      });
      assert.equal(blocked.evidence, undefined);
      if (reason === "CONTINUATION_RECEIPT_STALE")
        assert.equal(blocked.consumedAttempts, 3);
    }
    const mismatch = await executeAndCheckpoint(
      {
        task: { ...f.args.task, taskId: "other" },
        issueHandoffRef: handoff.reference,
        input: edit("value: 2", "value: 9"),
      },
      f.context,
    );
    assert.equal(mismatch.reason, "CONTINUATION_TASK_MISMATCH");
    assert.equal(mismatch.evidence, undefined);
    assert.equal(
      await readFile(path.join(f.directory, "source.txt"), "utf8"),
      before,
    );
    const fixed = await executeAndCheckpoint(
      {
        issueHandoffRef: handoff.reference,
        input: edit(
          "value: 2",
          'value: 2, acceptStatus: value => ["draft","accepted"].includes(value)',
        ),
        contextUpdates: [
          {
            kind: "add_obligation",
            id: "quote-status",
            text: "Reject invalid imported quote statuses",
            reason: "Independent review regression discovery",
          },
          {
            kind: "add_check",
            reason: "Exercise accepted and invalid imported statuses",
            check: {
              name: "status regression",
              command: [
                process.execPath,
                "-e",
                readModule +
                  'assert.equal(module.exports.acceptStatus("invalid"),false);assert.equal(module.exports.acceptStatus("draft"),true);console.log("2 tests passed")',
              ],
              successCondition: validateTests,
            },
          },
        ],
      },
      f.context,
    );
    assert.equal(fixed.stage, "COMMITTED", JSON.stringify(fixed));
    assert.equal(fixed.evidence.attempt, 4);
    const record = await authenticateTaskEvidence(
      f.directory,
      fixed.evidence.reference,
      f.args.task,
    );
    assert.equal(record.args.baseRef, f.base);
    assert.equal(
      record.args.deliveryContext.obligations.some(
        (o) => o.id === "quote-status",
      ),
      true,
    );
    assert.equal(record.args.previousAttempt, finding.evidence.reference);
    assert.equal(record.args.issueHandoffRef, undefined);
    assert.equal(f.confirmations(), 1);
  },
);

test(
  "an interrupted evidence write resumes finalization with exactly one association per role and one completion",
  integration,
  async (t) => {
    const f = await fixture(t);
    const counter = path.join(f.directory, ".git", "evidence-calls");
    t.after(() => { delete process.env.FAIL_SCAFFOLD_EVIDENCE_AT; delete process.env.FAIL_SCAFFOLD_EVIDENCE_COUNTER; });
    process.env.FAIL_SCAFFOLD_EVIDENCE_AT = "2";
    process.env.FAIL_SCAFFOLD_EVIDENCE_COUNTER = counter;
    const result = await executeAndCheckpoint(f.args, f.context, { invokeConductor: f.finalCommand });
    assert.equal(result.status, "BLOCKED", JSON.stringify(result));
    assert.equal(result.implementationStatus, "PASSED");
    // The first association landed, the second did not; nothing was completed or committed.
    let feature = (await f.call("list")).feature;
    assert.deepEqual(feature.evidence.map((e) => [e.requirement, e.role]), [["R1", "contribute"]]);
    assert.equal(feature.tasks.F.status, "in_progress");
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    const attempts = feature.tasks.F.attempts;
    delete process.env.FAIL_SCAFFOLD_EVIDENCE_AT;
    const recovered = await finalizeVerifiedTask(f.finalizeArgs(result), f.context);
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    feature = (await f.call("list")).feature;
    // The retry replays the first association unchanged and adds only the missing one.
    assert.deepEqual(feature.evidence.map((e) => [e.requirement, e.role, e.receipt]),
      [["R1", "contribute", result.evidence.reference], ["R1", "verify", result.evidence.reference]]);
    assert.deepEqual(feature.tasks.F.attempts, attempts, "consumed attempts are unchanged");
    assert.equal(feature.tasks.F.history.filter((h) => h.evidence).length, 1, "completed once");
    assert.deepEqual(feature.history.map((h) => [h.kind, h.task_id]), [["checkpoint", "F"]]);
    assert.equal(f.git("rev-list", "--count", f.base + "..HEAD"), "1");
    assert.equal((await f.call("requirements")).requirements[0].evidence.status, "satisfied");
  },
);

test(
  "requirement evidence binds the stable id to the completing attempt, its tree and the independent review",
  integration,
  async (t) => {
    const f = await fixture(t);
    const result = await executeAndCheckpoint(f.args, f.context, { invokeConductor: f.finalCommand });
    assert.equal(result.status, "PASSED", JSON.stringify(result));
    const record = await readEvidence(f.directory, result.evidence.reference);
    // The reviewer was asked for the stable id, never a position, and verified it.
    const item = record.args.deliveryContext.contractItems.find((i) => i.requirement === "R1");
    const binding = requirementBinding("R1", { contributors: ["F"], verifiers: ["F"] });
    // The only issue owns its requirement (SA-702 contract roles).
    assert.deepEqual(item, { id: "requirement:R1", requirement: "R1", text: "Source says after", roles: ["contribute", "verify"], binding,
      role: "owned" });
    assert.match(record.args.requirements, /"requirements":\[\{"id":"requirement:R1"/);
    // The review.request/v2 handoff asks for the requirement by its exact id as an obligation (SA-701.1.3).
    const handed = JSON.parse(await readFile(path.join(result.checkpoint.finalizationDirectory, "review-evidence.json"), "utf8"));
    assert.equal(handed.schema, "review.request/v2");
    assert.ok(handed.obligations.some((o) => o.id === "requirement:R1" && o.question.endsWith("Source says after")),
      JSON.stringify(handed.obligations));
    const feature = (await f.call("list")).feature;
    const design = feature.tasks.F.designs.at(-1).reference;
    assert.deepEqual(feature.evidence.map((e) => [e.task_id, e.requirement, e.role, e.basis, e.receipt, e.tree, e.binding, e.design]), [
      ["F", "R1", "contribute", "independent-review", result.evidence.reference, record.after.tree, binding, design],
      ["F", "R1", "verify", "independent-review", result.evidence.reference, record.after.tree, binding, design],
    ]);
    // Each retained artifact is exactly what the authenticated receipt and Scaffold's mapping say, including
    // the reviewer's own evidence text, the attempt's Git base and tree.
    const review = record.result.conductor.review;
    const assessment = review.obligation_assessments.find((a) => a.obligation_id === "requirement:R1");
    assert.equal(record.args.baseRef, f.base);
    for (const [index, role] of ["contribute", "verify"].entries()) {
      const retained = (await f.call("artifact-get", { payload: { reference: feature.evidence[index].reference } })).artifact;
      assert.deepEqual(retained, {
        schema: "pi.requirement-evidence/v1", feature_id: "F", instance_id: feature.workflow.instance_id, task_id: "F",
        requirement: { id: "R1", text: "Source says after" }, role, basis: "independent-review",
        receipt: result.evidence.reference, attempt: record.attempt, base: f.base, tree: record.after.tree, design, binding,
        review: { review_id: review.review_id, obligation_id: "requirement:R1", disposition: "verified", evidence: assessment.evidence },
      });
    }
    // Planning again from the same receipt and mapping yields identical artifacts, whose content-addressed
    // references are the ones already recorded: a retry can only replay, never add.
    const again = await plannedRequirementEvidence(f.directory, feature, record, result.evidence.reference);
    assert.deepEqual(again, await plannedRequirementEvidence(f.directory, feature, record, result.evidence.reference));
    for (const [index, planned] of again.entries())
      assert.equal((await f.call("artifact-put", { payload: planned.artifact })).reference, feature.evidence[index].reference);
    const view = (await f.call("requirements")).requirements[0];
    assert.equal(view.evidence.status, "satisfied");
    assert.equal(view.evidence.independent_verification, true);

    // Final validation asks the reviewer to assess every canonical requirement by id; skipping one blocks.
    const finalArgs = {
      featureId: "F", designRef: f.args.task.designRef, branch: "feature/automatic", featureBaseRef: f.base,
      headRef: result.nextBaseRef, buildCommand: [process.execPath, "-e", 'console.log("build passed")'],
      testCommand: [process.execPath, "-e", 'console.log("3 tests passed")'], testSuccessPattern: "3 tests passed",
    };
    process.env.EXPECTED_REVIEW_REQUIREMENTS = "*";
    process.env.REVIEW_FIXTURE_SKIP_REQUIREMENTS = "1";
    const unassessed = await validateFeature(finalArgs, f.context, { authorize: () => featureAuthorized(finalArgs, f.context) });
    assert.equal(unassessed.status, "BLOCKED", JSON.stringify(unassessed));
    assert.match(unassessed.message, /requirement:R1 \[not assessed\]/);
    delete process.env.REVIEW_FIXTURE_SKIP_REQUIREMENTS;
    const passed = await validateFeature(finalArgs, f.context, { authorize: () => featureAuthorized(finalArgs, f.context) });
    assert.equal(passed.status, "PASSED", JSON.stringify(passed));

    // Re-authenticating a retained result applies the same per-id rule. Each forged copy differs from the
    // genuine record only in one requirement assessment, so nothing else can be what refuses it.
    const retainedResult = await readFeatureEvidence(f.directory, passed.evidenceRef);
    const resume = (resumeEvidenceRef) => validateFeature({ ...finalArgs, resumeEvidenceRef }, f.context,
      { authorize: () => featureAuthorized(finalArgs, f.context) });
    const requirementAssessment = (a) => a.obligation_id === "requirement:R1";
    for (const [mutate, shown] of [
      [(list) => list.filter((a) => !requirementAssessment(a)), /requirement:R1 \[not assessed\]/],
      // A bare or differently cased id is recognised (SA-701.1.1); an id naming no required requirement is not.
      [(list) => list.map((a) => requirementAssessment(a) ? { ...a, obligation_id: "requirement:R9" } : a), /requirement:R1 \[not assessed\]/],
      [(list) => list.map((a) => requirementAssessment(a) ? { ...a, disposition: "unresolved" } : a), /requirement:R1 \[unresolved\]/],
      [(list) => list.map((a) => requirementAssessment(a) ? { ...a, disposition: "not_applicable" } : a), /requirement:R1 \[not_applicable\]/],
      [(list) => list.map((a) => requirementAssessment(a) ? { ...a, evidence: " " } : a), /Invalid independent obligation assessments/],
    ]) {
      const forged = structuredClone(retainedResult);
      forged.review.obligation_assessments = mutate(forged.review.obligation_assessments);
      const { reference } = await f.call("artifact-put", { payload: forged });
      const refused = await resume(reference);
      assert.equal(refused.status, "BLOCKED", JSON.stringify(refused));
      assert.match(refused.message, shown);
    }
    const recovered = await resume(passed.evidenceRef);
    assert.equal(recovered.status, "PASSED", JSON.stringify(recovered));
    assert.equal(recovered.recovered, true);
  },
);

// Each case names the BLOCKED reason it must report (SA-701.1.4, SA-701.1.5); an invalid review output has its own.
const REASON_OF = { unresolved: "REQUIREMENT_UNRESOLVED", unassessed: "REQUIREMENTS_UNASSESSED" };
for (const [label, configure, shown, kind] of [
  ["not_applicable", () => { process.env.REVIEW_FIXTURE_REQUIREMENT_DISPOSITION = "not_applicable"; }, /requirement:R1 \[not_applicable\]/, "unresolved"],
  ["unresolved", () => { process.env.REVIEW_FIXTURE_REQUIREMENT_DISPOSITION = "unresolved"; }, /requirement:R1 \[unresolved\]/, "unresolved"],
  ["missing", () => { process.env.REVIEW_FIXTURE_SKIP_REQUIREMENTS = "1"; }, /requirement:R1 \[not assessed\]/, "unassessed"],
  // An id naming no required requirement (a bare or differently cased id is recognised, SA-701.1.1).
  ["assessed under a wrong id", () => { process.env.REVIEW_FIXTURE_REQUIREMENT_ID = "requirement:R9"; }, /requirement:R1 \[not assessed\]/, "unassessed"],
  // Review CLI output with an empty evidence string is itself invalid, so it can never authorize anything.
  ["verified with empty evidence", () => { process.env.REVIEW_FIXTURE_REQUIREMENT_EVIDENCE = " "; }, /Invalid independent obligation assessments/, null],
])
  for (const change of [true, false])
  test(
    "an approved review that leaves a required requirement " + label + " cannot complete the task (" +
      (change ? "with" : "without") + " a source change)",
    integration,
    async (t) => {
      const f = await fixture(t);
      configure();
      if (!change) f.args.input = JSON.stringify({ operations: [] });
      const result = await executeAndCheckpoint(f.args, f.context, { invokeConductor: f.finalCommand });
      assert.notEqual(result.status, "PASSED", JSON.stringify(result));
      assert.match(JSON.stringify(result), shown, JSON.stringify({ status: result.status, reason: result.reason, message: result.message }));
      if (kind) {
        assert.equal(result.status, "BLOCKED");
        assert.equal(result.reason, REASON_OF[kind], result.message);
        assert.deepEqual(result.requirements, ["requirement:R1"]);
        assert.deepEqual(result.requirementDetail, kind === "unresolved"
          ? { unresolved: ["requirement:R1"], unassessed: [] } : { unresolved: [], unassessed: ["requirement:R1"] });
        // An unresolved block quotes the reviewer's own reason.
        if (kind === "unresolved") assert.match(result.message, /requirement:R1 \[(unresolved|not_applicable)\]: "Independent fixture inspected the change against requirement:R1"/);
        // An unassessed block offers a verification-only retry from this attempt.
        if (kind === "unassessed") {
          const envelope = failureEnvelope("execute_and_review", result);
          assert.equal(envelope.code, "REQUIREMENTS_UNASSESSED");
          assert.deepEqual(envelope.continuation, { previousAttempt: result.evidence.reference, input: '{"operations":[]}' });
          assert.ok(envelope.next.some((step) => /not re-applied/.test(step) && /reused on the unchanged tree/.test(step)), JSON.stringify(envelope.next));
        }
      }
      const feature = (await f.call("list")).feature;
      assert.equal(feature.tasks.F.status, "in_progress");
      assert.deepEqual(feature.evidence ?? [], [], "nothing is recorded for unverified work");
      assert.equal(f.git("rev-parse", "HEAD"), f.base);
      // Finalizing the same receipt by hand is refused as well.
      const forced = await finalizeVerifiedTask(f.finalizeArgs(result), f.context);
      assert.equal(forced.ok, false);
      assert.equal((await f.call("list")).feature.tasks.F.status, "in_progress");
    },
  );

test(
  "a v2 review that stops with required requirements unanswered is BLOCKED naming them, and recovers by verification only",
  integration,
  async (t) => {
    const f = await fixture(t);
    process.env.REVIEW_FIXTURE_STATUS = "INDETERMINATE";
    process.env.REVIEW_FIXTURE_REASON = "LIMIT_EXCEEDED";
    process.env.REVIEW_FIXTURE_UNANSWERED = "1";
    const first = await executeAndCheckpoint(f.args, f.context);
    assert.equal(first.status, "BLOCKED", JSON.stringify(first));
    assert.equal(first.reason, "REQUIREMENTS_UNASSESSED", first.message);
    assert.deepEqual(first.requirements, ["requirement:R1"]);
    assert.deepEqual(first.requirementDetail, { unresolved: [], unassessed: ["requirement:R1"] });
    assert.match(first.message, /not assessed before the independent review stopped \(LIMIT_EXCEEDED\): requirement:R1/);
    const envelope = failureEnvelope("execute_and_review", first);
    assert.equal(envelope.code, "REQUIREMENTS_UNASSESSED");
    assert.deepEqual(envelope.continuation, { previousAttempt: first.evidence.reference, input: '{"operations":[]}' });
    // The budget stop's guidance: a revised budget is required; resuming alone is not a revision.
    assert.ok(envelope.next.some((step) => /must also raise the exhausted budget/.test(step) &&
      /LIMIT_EXCEEDED needs reviewMaxTurns or reviewMaxToolCalls/.test(step) &&
      /BUDGET_EXHAUSTED \(wall clock or cost\) needs reviewWallClockBudgetSecs or reviewMaxCostUsd/.test(step)),
      JSON.stringify(envelope.next));
    assert.ok(envelope.next.some((step) => /reviewResume: true is only an optional addition/.test(step)), JSON.stringify(envelope.next));
    assert.match(first.message, /with a raised reviewMaxTurns or reviewMaxToolCalls$/);
    delete process.env.REVIEW_FIXTURE_UNANSWERED;
    process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
    const latest = await inspectIssueAttempt({ reference: first.evidence.reference }, f.context);
    const resumeOnly = await executeAndCheckpoint({ ...latest.continuation, input: '{"operations":[]}', reviewResume: true }, f.context);
    assert.equal(resumeOnly.status, "BLOCKED", JSON.stringify(resumeOnly));
    assert.equal(resumeOnly.reason, "RESOURCE_PAUSED", JSON.stringify(resumeOnly));
    // The verification-only retry, with the raised budget the stop calls for, completes the task.
    const delivered = await executeAndCheckpoint({ ...latest.continuation, input: '{"operations":[]}', reviewMaxTurns: 21 }, f.context);
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    assert.equal(delivered.evidence.attempt, 2);
  },
);

test(
  "a stopped review that names no required requirement keeps its own classification",
  integration,
  async (t) => {
    const f = await fixture(t);
    process.env.REVIEW_FIXTURE_STATUS = "INDETERMINATE";
    process.env.REVIEW_FIXTURE_REASON = "LIMIT_EXCEEDED";
    const first = await executeAndCheckpoint(f.args, f.context);
    assert.equal(first.status, "BLOCKED", JSON.stringify(first));
    assert.notEqual(first.reason, "REQUIREMENTS_UNASSESSED");
    assert.equal(failureEnvelope("execute_and_review", first).code, "LIMIT_EXCEEDED");
  },
);

const twoRequirements = { requirements: [{ id: "R1", text: "Source says after" }, { id: "R2", text: "Source has no other text" }] };
const reusableEnvironment = { files: [], variables: [], executables: [process.execPath] };
const traceCount = async (f, kind) =>
  (await readFile(path.join(f.directory, ".git", "trace"), "utf8")).split("\n").filter((l) => l === kind).length;
const requestLog = async (file) =>
  (await readFile(file, "utf8")).trim().split("\n").map((line) => JSON.parse(line));

test(
  "a verification-only retry asks only for the requirements the previous review did not verify, reuses checks and commits",
  integration,
  async (t) => {
    const f = await fixture(t, twoRequirements);
    const log = path.join(f.directory, ".git", "review-requests");
    f.args.checkEnvironmentInputs = reusableEnvironment;
    process.env.REVIEW_FIXTURE_REQUEST_LOG = log;
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-one";
    process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS = "requirement:R2";
    const first = await executeAndCheckpoint(f.args, f.context, { invokeConductor: f.finalCommand });
    assert.equal(first.status, "BLOCKED", JSON.stringify(first));
    assert.equal(first.reason, "REQUIREMENTS_UNASSESSED", first.message);
    assert.deepEqual(first.requirements, ["requirement:R2"]);
    const checksRun = await traceCount(f, "check");
    delete process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS;
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-two";
    // This reviewer assesses a requirement only when the request asks for it, so the retry can only pass if the
    // previous review's verification of R1 is carried forward.
    process.env.REVIEW_FIXTURE_OBLIGATIONS_ONLY = "1";
    const latest = await inspectIssueAttempt({ reference: first.evidence.reference }, f.context);
    const delivered = await executeAndCheckpoint({ ...latest.continuation, input: '{"operations":[]}' }, f.context,
      { invokeConductor: f.finalCommand });
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    assert.equal(delivered.stage, "COMMITTED");
    assert.equal(delivered.evidence.attempt, 2);
    assert.equal(f.git("rev-list", "--count", f.base + "..HEAD"), "1");
    // Checks were reused, not re-run, and the review ran again over the full context.
    assert.equal(await traceCount(f, "check"), checksRun);
    const [, second] = await requestLog(log);
    assert.equal(second.schema, "review.request/v2");
    assert.deepEqual(second.obligations.filter((o) => o.id.startsWith("requirement:")).map((o) => o.id), ["requirement:R2"]);
    assert.match(second.context, /"id":"requirement:R1"/, "the context still states every requirement");
    const record = await readEvidence(f.directory, delivered.evidence.reference);
    assert.ok(record.result.conductor.runner.receipts[1].reusedFrom, "the check result was reused");
    assert.deepEqual(record.args.reviewCarried.map(({ obligation_id, disposition, carried_from }) => ({ obligation_id, disposition, carried_from })),
      [{ obligation_id: "requirement:R1", disposition: "verified", carried_from: "review-one" }]);
    // Evidence cites the review that verified each requirement.
    const feature = (await f.call("list")).feature;
    assert.equal(feature.tasks.F.status, "completed");
    const cited = {};
    for (const e of feature.evidence) {
      const artifact = (await f.call("artifact-get", { payload: { reference: e.reference } })).artifact;
      assert.equal(artifact.receipt, delivered.evidence.reference);
      cited[e.requirement] = artifact.review;
    }
    assert.equal(cited.R1.review_id, "review-one");
    assert.equal(cited.R1.carried_from, "review-one");
    assert.equal(cited.R1.carried_into, "review-two");
    assert.equal(cited.R2.review_id, "review-two");
    assert.equal(cited.R2.carried_from, undefined);
    // A receipt whose carried set no longer re-derives from the previous attempt yields no evidence.
    const forged = { ...record, args: { ...record.args, reviewCarried: record.args.reviewCarried.map((a) => ({ ...a, evidence: "forged" })) } };
    await assert.rejects(plannedRequirementEvidence(f.directory, feature, forged, delivered.evidence.reference),
      /carried-forward assessments do not re-derive/);
  },
);

test(
  "a requirement first counted from a non-canonical spelling keeps that spelling through a verification-only retry",
  integration,
  async (t) => {
    const f = await fixture(t, twoRequirements);
    f.args.checkEnvironmentInputs = reusableEnvironment;
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-one";
    process.env.REVIEW_FIXTURE_SPELL = "requirement:R1=R1";
    process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS = "requirement:R2";
    const first = await executeAndCheckpoint(f.args, f.context, { invokeConductor: f.finalCommand });
    assert.equal(first.reason, "REQUIREMENTS_UNASSESSED", JSON.stringify(first));
    assert.deepEqual(first.requirements, ["requirement:R2"]);
    delete process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS;
    delete process.env.REVIEW_FIXTURE_SPELL;
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-two";
    process.env.REVIEW_FIXTURE_OBLIGATIONS_ONLY = "1";
    const delivered = await executeAndCheckpoint({ previousAttempt: first.evidence.reference, input: '{"operations":[]}' },
      f.context, { invokeConductor: f.finalCommand });
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    assert.equal(delivered.stage, "COMMITTED");
    const record = await readEvidence(f.directory, delivered.evidence.reference);
    // The carried assessment keeps the canonical id and the spelling the verifying review used.
    assert.deepEqual(record.args.reviewCarried.map(({ obligation_id, assessed_as, carried_from }) =>
      ({ obligation_id, assessed_as, carried_from })),
    [{ obligation_id: "requirement:R1", assessed_as: "R1", carried_from: "review-one" }]);
    // The completing receipt records the normalisation, naming the review that made it.
    assert.deepEqual(record.requirementNormalisations,
      [{ requirement: "R1", canonical: "requirement:R1", assessed_as: "R1", carried_from: "review-one" }]);
    // Evidence cites the canonical id and keeps the original spelling.
    const feature = (await f.call("list")).feature;
    assert.equal(feature.tasks.F.status, "completed");
    const cited = {};
    for (const e of feature.evidence)
      cited[e.requirement] = (await f.call("artifact-get", { payload: { reference: e.reference } })).artifact.review;
    assert.equal(cited.R1.obligation_id, "requirement:R1");
    assert.equal(cited.R1.assessed_as, "R1");
    assert.equal(cited.R1.review_id, "review-one");
    assert.equal(cited.R2.assessed_as, undefined);
  },
);

test(
  "a review that stops on its turn limit keeps what it verified: the retry asks only for the rest",
  integration,
  async (t) => {
    const f = await fixture(t, twoRequirements);
    const log = path.join(f.directory, ".git", "review-requests");
    process.env.REVIEW_FIXTURE_REQUEST_LOG = log;
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-one";
    // The reviewer verified R1, then ran out of turns before answering R2, and returned no unanswered list.
    process.env.REVIEW_FIXTURE_STATUS = "INDETERMINATE";
    process.env.REVIEW_FIXTURE_REASON = "LIMIT_EXCEEDED";
    process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS = "requirement:R2";
    const first = await executeAndCheckpoint(f.args, f.context, { invokeConductor: f.finalCommand });
    assert.equal(first.status, "BLOCKED", JSON.stringify(first));
    assert.equal(first.reason, "REQUIREMENTS_UNASSESSED", first.message);
    assert.deepEqual(first.requirements, ["requirement:R2"]);
    assert.match(first.message, /stopped \(LIMIT_EXCEEDED\): requirement:R2\..*with a raised reviewMaxTurns or reviewMaxToolCalls$/);
    delete process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS;
    process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-two";
    process.env.REVIEW_FIXTURE_OBLIGATIONS_ONLY = "1";
    // The verification-only retry, with the raised budget the stop calls for.
    const delivered = await executeAndCheckpoint({ previousAttempt: first.evidence.reference, input: '{"operations":[]}',
      reviewMaxTurns: 21 }, f.context, { invokeConductor: f.finalCommand });
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    assert.equal(delivered.stage, "COMMITTED");
    const [, second] = await requestLog(log);
    assert.deepEqual(second.obligations.filter((o) => o.id.startsWith("requirement:")).map((o) => o.id), ["requirement:R2"],
      "only the requirement the stopped review did not verify is asked again");
    // The reviewer is told not to answer the carried id, which the completion gate would reject.
    assert.match(second.context, /Carried forward: an earlier independent review of this same tree and context already verified requirement:R1\. These are not in this request's obligations: do not assess them/);
    const record = await readEvidence(f.directory, delivered.evidence.reference);
    assert.deepEqual(record.args.reviewCarried.map(({ obligation_id, carried_from }) => ({ obligation_id, carried_from })),
      [{ obligation_id: "requirement:R1", carried_from: "review-one" }]);
    // The stopped review never authorized a commit: only the retry's approved review did.
    const feature = (await f.call("list")).feature;
    assert.equal(feature.tasks.F.status, "completed");
    for (const e of feature.evidence)
      assert.equal((await f.call("artifact-get", { payload: { reference: e.reference } })).artifact.receipt, delivered.evidence.reference);
  },
);

test(
  "answers a stopped review gave about a tree that changed during review never carry onto the changed tree",
  integration,
  async (t) => {
    const f = await fixture(t, twoRequirements);
    const log = path.join(f.directory, ".git", "review-requests");
    process.env.REVIEW_FIXTURE_REQUEST_LOG = log;
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-one";
    // The reviewer verified R1 and ran out of turns before R2, while the source changed under it.
    process.env.REVIEW_FIXTURE_STATUS = "INDETERMINATE";
    process.env.REVIEW_FIXTURE_REASON = "LIMIT_EXCEEDED";
    process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS = "requirement:R2";
    process.env.REVIEW_FIXTURE_DRIFT = "1";
    const first = await executeAndCheckpoint(f.args, f.context, { invokeConductor: f.finalCommand });
    assert.equal(first.status, "BLOCKED", JSON.stringify(first));
    assert.equal(first.reason, "REQUIREMENTS_UNASSESSED", first.message);
    const stopped = await readEvidence(f.directory, first.evidence.reference);
    assert.notEqual(stopped.reviewSnapshot.digest, stopped.after.digest, "the review examined another tree than the one left");
    delete process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS;
    delete process.env.REVIEW_FIXTURE_DRIFT;
    process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-two";
    process.env.REVIEW_FIXTURE_OBLIGATIONS_ONLY = "1";
    const delivered = await executeAndCheckpoint({ previousAttempt: first.evidence.reference, input: '{"operations":[]}',
      reviewMaxTurns: 21 }, f.context, { invokeConductor: f.finalCommand });
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    const [, second] = await requestLog(log);
    assert.deepEqual(second.obligations.filter((o) => o.id.startsWith("requirement:")).map((o) => o.id),
      ["requirement:R1", "requirement:R2"], "both requirements are asked again about the tree as it is now");
    const record = await readEvidence(f.directory, delivered.evidence.reference);
    assert.equal(record.args.reviewCarried, undefined);
    for (const e of (await f.call("list")).feature.evidence)
      assert.equal((await f.call("artifact-get", { payload: { reference: e.reference } })).artifact.review.review_id, "review-two");
  },
);

test(
  "a review resumed after a carry-forward retry continues the same request and keeps the carried answer",
  integration,
  async (t) => {
    const f = await fixture(t, twoRequirements);
    const log = path.join(f.directory, ".git", "review-requests");
    process.env.REVIEW_FIXTURE_REQUEST_LOG = log;
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-one";
    process.env.REVIEW_FIXTURE_STATUS = "INDETERMINATE";
    process.env.REVIEW_FIXTURE_REASON = "LIMIT_EXCEEDED";
    process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS = "requirement:R2";
    // First review: R1 verified, then the turn limit.
    const first = await executeAndCheckpoint(f.args, f.context, { invokeConductor: f.finalCommand });
    assert.equal(first.reason, "REQUIREMENTS_UNASSESSED", first.message);
    // Verification-only retry: R1 carries, only R2 is asked, and this review also stops, leaving a checkpoint.
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-two";
    process.env.REVIEW_FIXTURE_OBLIGATIONS_ONLY = "1";
    process.env.REVIEW_FIXTURE_CHECKPOINT = "1";
    const second = await executeAndCheckpoint({ previousAttempt: first.evidence.reference, input: '{"operations":[]}',
      reviewMaxTurns: 21 }, f.context, { invokeConductor: f.finalCommand });
    assert.equal(second.reason, "REQUIREMENTS_UNASSESSED", second.message);
    assert.deepEqual(second.requirements, ["requirement:R2"]);
    // Resume that review: same request (so review-cli accepts the checkpoint), R1 still carried, R2 answered.
    delete process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS;
    delete process.env.REVIEW_FIXTURE_CHECKPOINT;
    process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-three";
    const delivered = await executeAndCheckpoint({ previousAttempt: second.evidence.reference, input: '{"operations":[]}',
      reviewResume: true, reviewMaxTurns: 40 }, f.context, { invokeConductor: f.finalCommand });
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    assert.equal(delivered.stage, "COMMITTED");
    assert.match(await readFile(path.join(f.directory, ".git/trace"), "utf8"), /resumed\n/);
    const [, asked, resumed] = await requestLog(log);
    assert.deepEqual(resumed.obligations, asked.obligations, "the resumed review is asked exactly what was asked before");
    const record = await readEvidence(f.directory, delivered.evidence.reference);
    assert.deepEqual(record.args.reviewCarried.map(({ obligation_id, carried_from }) => ({ obligation_id, carried_from })),
      [{ obligation_id: "requirement:R1", carried_from: "review-one" }]);
    assert.equal((await f.call("list")).feature.tasks.F.status, "completed");
  },
);

test(
  "a second verification-only retry keeps what the first carried, citing the review that verified it",
  integration,
  async (t) => {
    const f = await fixture(t, twoRequirements);
    const log = path.join(f.directory, ".git", "review-requests");
    process.env.REVIEW_FIXTURE_REQUEST_LOG = log;
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-one";
    process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS = "requirement:R2";
    process.env.REVIEW_FIXTURE_OBLIGATIONS_ONLY = "1";
    const first = await executeAndCheckpoint(f.args, f.context);
    assert.equal(first.reason, "REQUIREMENTS_UNASSESSED", JSON.stringify(first));
    // The first retry is asked only for R2 and leaves it unassessed again.
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-two";
    const second = await executeAndCheckpoint({ previousAttempt: first.evidence.reference, input: '{"operations":[]}' }, f.context);
    assert.equal(second.reason, "REQUIREMENTS_UNASSESSED", JSON.stringify(second));
    assert.deepEqual(second.requirements, ["requirement:R2"]);
    delete process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS;
    process.env.REVIEW_FIXTURE_REVIEW_ID = "review-three";
    const delivered = await executeAndCheckpoint({ previousAttempt: second.evidence.reference, input: '{"operations":[]}' }, f.context);
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    assert.equal(delivered.evidence.attempt, 3);
    const requested = (await requestLog(log)).map((r) => r.obligations.filter((o) => o.id.startsWith("requirement:")).map((o) => o.id));
    assert.deepEqual(requested, [["requirement:R1", "requirement:R2"], ["requirement:R2"], ["requirement:R2"]]);
    const cited = {};
    for (const e of (await f.call("list")).feature.evidence)
      cited[e.requirement] = (await f.call("artifact-get", { payload: { reference: e.reference } })).artifact.review.review_id;
    assert.deepEqual(cited, { R1: "review-one", R2: "review-three" });
  },
);

test(
  "a verification-only retry whose context changed carries nothing forward and asks for every requirement",
  integration,
  async (t) => {
    const f = await fixture(t, twoRequirements);
    const log = path.join(f.directory, ".git", "review-requests");
    process.env.REVIEW_FIXTURE_REQUEST_LOG = log;
    process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS = "requirement:R2";
    const first = await executeAndCheckpoint(f.args, f.context);
    assert.equal(first.reason, "REQUIREMENTS_UNASSESSED", JSON.stringify(first));
    delete process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS;
    process.env.REVIEW_FIXTURE_OBLIGATIONS_ONLY = "1";
    const latest = await inspectIssueAttempt({ reference: first.evidence.reference }, f.context);
    const ref = "a".repeat(32);
    const acknowledged = async () => {
      const feature = (await f.call("list")).feature;
      return retainedDecisions(f.directory, feature, {
        ticket: feature.id, branch: feature.branch, baseline: feature.base,
      }, [ref]);
    };
    assert.deepEqual(await acknowledged(), []);
    const delivered = await executeAndCheckpoint({
      ...latest.continuation,
      input: '{"operations":[]}',
      contextUpdates: [{ kind: "add_obligation", text: `[decision:${ref}] Source ends without a newline`, reason: "Discovered while retrying" }],
    }, f.context);
    assert.equal(delivered.status, "PASSED", JSON.stringify(delivered));
    assert.deepEqual(await acknowledged(), [ref]);
    const [, second] = await requestLog(log);
    assert.deepEqual(second.obligations.filter((o) => o.id.startsWith("requirement:")).map((o) => o.id),
      ["requirement:R1", "requirement:R2"]);
    const record = await readEvidence(f.directory, delivered.evidence.reference);
    assert.equal(record.args.reviewCarried, undefined);
  },
);

test(
  "a caller cannot supply carried-forward assessments",
  integration,
  async (t) => {
    const f = await fixture(t, twoRequirements);
    process.env.REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS = "requirement:R2";
    const forged = [{ obligation_id: "requirement:R2", disposition: "verified", evidence: "claimed", carried_from: "nobody" }];
    const first = await executeAndCheckpoint({ ...f.args, reviewCarried: forged }, f.context);
    assert.equal(first.reason, "REQUIREMENTS_UNASSESSED", JSON.stringify(first));
    const record = await readEvidence(f.directory, first.evidence.reference);
    assert.equal(record.args.reviewCarried, undefined);
  },
);

// SA-701 expected behaviour 1.1-1.5, end to end through execute_and_review with fixture executables. Each case
// starts from a fresh feature; the focused tests above cover the same paths in more detail.
test("SA-701 matrix: requirement assessment outcomes 1.1-1.5 through execute_and_review", integration, async (t) => {
  const deliver = async (st, env) => {
    const f = await fixture(st);
    Object.assign(process.env, env);
    const result = await executeAndCheckpoint(f.args, f.context, { invokeConductor: f.finalCommand });
    const trace = (await readFile(path.join(f.directory, ".git", "trace"), "utf8")).split("\n");
    return { f, result, trace, record: await readEvidence(f.directory, result.evidence.reference) };
  };
  const committed = (f, result) => {
    assert.equal(result.status, "PASSED", JSON.stringify(result));
    assert.equal(result.stage, "COMMITTED");
    assert.equal(result.evidence.attempt, 1, "no new attempt");
    assert.equal(f.git("rev-list", "--count", f.base + "..HEAD"), "1");
  };
  const blockedNaming = async (f, result, reason) => {
    assert.equal(result.status, "BLOCKED", JSON.stringify(result));
    assert.equal(result.reason, reason, result.message);
    assert.deepEqual(result.requirements, ["requirement:R1"]);
    assert.match(result.message, /requirement:R1/);
    assert.equal(f.git("rev-parse", "HEAD"), f.base, "nothing is committed");
    assert.equal((await f.call("list")).feature.tasks.F.status, "in_progress");
  };

  for (const spelled of ["R1", " Requirement : r1 "])
    await t.test("1.1 a recognisable non-canonical id (" + JSON.stringify(spelled) + ") counts, and the receipt records it", async (st) => {
      const { f, result, record } = await deliver(st, { REVIEW_FIXTURE_REQUIREMENT_ID: spelled });
      committed(f, result);
      assert.deepEqual(record.requirementNormalisations, [{ requirement: "R1", canonical: "requirement:R1", assessed_as: spelled }]);
      // Evidence still cites the exact canonical id.
      const feature = (await f.call("list")).feature;
      const artifact = (await f.call("artifact-get", { payload: { reference: feature.evidence[0].reference } })).artifact;
      assert.equal(artifact.review.obligation_id, "requirement:R1");
      assert.equal(artifact.review.assessed_as, spelled);
    });

  for (const spelled of ["R9", "requirement:R1-extra"])
    await t.test("1.2 an id that matches no required id (" + spelled + ") is not assessed, never guessed", async (st) => {
      const { f, result } = await deliver(st, { REVIEW_FIXTURE_REQUIREMENT_ID: spelled });
      await blockedNaming(f, result, "REQUIREMENTS_UNASSESSED");
    });

  await t.test("1.3 an APPROVED v2 completion missing a required id is caught inside the review", async (st) => {
    const { f, result, trace, record } = await deliver(st, {
      REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS: "requirement:R1", REVIEW_FIXTURE_V2_GATE: "1" });
    committed(f, result);
    assert.ok(trace.includes("completion-rejected requirement:R1"), trace.join("|"));
    assert.equal(trace.filter((l) => l === "review").length, 1, "one review, not a second attempt");
    assert.equal(record.result.conductor.review.obligation_assessments
      .filter((a) => a.obligation_id === "requirement:R1").length, 1);
  });

  await t.test("1.4 a review that still ends without the id is BLOCKED naming it, with a verification-only next", async (st) => {
    for (const env of [
      { REVIEW_FIXTURE_SKIP_REQUIREMENT_IDS: "requirement:R1" },
      { REVIEW_FIXTURE_STATUS: "INDETERMINATE", REVIEW_FIXTURE_REASON: "LIMIT_EXCEEDED", REVIEW_FIXTURE_UNANSWERED: "1" },
    ]) {
      const { f, result } = await deliver(st, env);
      await blockedNaming(f, result, "REQUIREMENTS_UNASSESSED");
      const envelope = failureEnvelope("execute_and_review", result);
      assert.deepEqual(envelope.continuation, { previousAttempt: result.evidence.reference, input: '{"operations":[]}' });
      for (const key of Object.keys(env)) delete process.env[key];
      process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
    }
  });

  for (const disposition of ["unresolved", "not_applicable"])
    await t.test("1.5 a requirement assessed " + disposition + " is a legitimate block quoting the reviewer", async (st) => {
      const { f, result } = await deliver(st, { REVIEW_FIXTURE_REQUIREMENT_DISPOSITION: disposition,
        REVIEW_FIXTURE_REQUIREMENT_EVIDENCE: "The greeting still lacks punctuation" });
      await blockedNaming(f, result, "REQUIREMENT_UNRESOLVED");
      assert.match(result.message, new RegExp("requirement:R1 \\[" + disposition + "\\]: \"The greeting still lacks punctuation\""));
    });
});

test("blank continuation fields are omitted and conflicting references still block", async () => {
  const precheck = async (args) => {
    const result = await executeAndCheckpoint(args, {}, { issueWorkflowOnly: true });
    assert.equal(result.status, "BLOCKED");
    return result.reason;
  };
  assert.equal(await precheck({ previousAttempt: "", issueHandoffRef: " " }), "AUTOMATIC_CHECKPOINT_CONTEXT");
  assert.equal(await precheck({ previousAttempt: "", issueHandoffRef: "invalid" }), "CONTINUATION_HANDOFF_INVALID");
  assert.equal(await precheck({ previousAttempt: "invalid", issueHandoffRef: "" }), await precheck({ previousAttempt: "invalid" }));
  assert.equal(await precheck({ previousAttempt: "receipt", issueHandoffRef: "handoff" }), "CONTINUATION_INPUT_CONFLICT");
});

test("task review escalation prefers the caller, then the receipt, then the environment", integration, async (t) => {
  const f = await fixture(t);
  const saved = process.env.REVIEW_ESCALATION_MODELS;
  t.after(() => {
    if (saved === undefined) delete process.env.REVIEW_ESCALATION_MODELS;
    else process.env.REVIEW_ESCALATION_MODELS = saved;
  });
  process.env.REVIEW_ESCALATION_MODELS = " mid/b, strong/c ";
  process.env.REVIEW_FIXTURE_STATUS = "INDETERMINATE";
  process.env.REVIEW_FIXTURE_REASON = "LIMIT_EXCEEDED";
  const first = await executeAndCheckpoint({ ...f.args, previousAttempt: "", issueHandoffRef: " " }, f.context);
  assert.equal(first.status, "BLOCKED", JSON.stringify(first));
  const retry = { previousAttempt: first.evidence.reference, input: '{"operations":[]}' };
  process.env.REVIEW_ESCALATION_MODELS = "other/d";
  const inherited = await hydrateContinuation(retry, f.context);
  assert.deepEqual(inherited.reviewEscalationModels, ["mid/b", "strong/c"]);
  assert.equal(inherited.reviewModel, "mid/b");
  const override = await hydrateContinuation({ ...retry, reviewEscalationModels: ["explicit/e"] }, f.context);
  assert.equal(override.reviewModel, "explicit/e");
});

test("headless continuation corrects an exact-text mismatch without replay", integration, async (t) => {
  const f = await fixture(t);
  const invoke = createInvoker(deliveryTools(), { cwd: f.directory, validate: createValidator() });
  const edit = (oldText, newText) => ({ type: "edit_file", path: "source.txt", edits: [{ oldText, newText }] });
  const requirements = "Keep the prefix.";
  process.env.EXPECTED_REVIEW_REQUIREMENTS = issueRequirements((await f.call("list")).feature.tasks.F, requirements);
  const first = await invoke("execute_and_review", {
    ...f.args, requirements,
    input: JSON.stringify({ operations: [edit("before", "prefix: pending"), edit("missing", "after")] }),
  });
  const failure = JSON.parse(first.content[0].text);
  assert.equal(failure.status, "NEEDS_DESIGN", first.content[0].text);
  assert.match(failure.failure.next.join(" "), /continue_execution/);
  const previousAttempt = failure.evidence?.reference;
  assert.ok(previousAttempt, first.content[0].text);
  const source = path.join(f.directory, "source.txt");
  assert.equal(await readFile(source, "utf8"), "prefix: pending");
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  const retry = { previousAttempt, input: JSON.stringify({ operations: [edit("pending", "after")] }) };
  const restart = await invoke("execute_and_review", { ...f.args, input: retry.input });
  assert.equal(restart.details?.status, "BLOCKED", restart.content[0].text);
  for (const ref of [{ previousAttempt }, { issueHandoffRef: previousAttempt }]) {
    const invalid = await invoke("execute_and_review", { ...f.args, ...ref });
    assert.match(invalid.content[0].text, /must NOT have additional properties/);
  }
  await writeFile(source, "drift");
  const stale = await invoke("continue_execution", retry);
  assert.equal(stale.details?.reason, "CONTINUATION_RECEIPT_INAPPLICABLE", stale.content[0].text);
  await writeFile(source, "prefix: pending");
  const resumed = await invoke("continue_execution", retry);
  assert.equal(resumed.details?.stage, "COMMITTED", resumed.content[0].text);
  assert.equal(f.git("show", "HEAD:source.txt"), "prefix: after");
  assert.equal(f.git("rev-parse", "HEAD^"), f.base);
  assert.equal(await readFile(path.join(f.directory, ".git/trace"), "utf8"), "mismatch\nexecutor\ncheck\n");
  assert.equal(resumed.details.evidence.attempt, 2);
  const original = await readEvidence(f.directory, previousAttempt);
  const record = await authenticateTaskEvidence(f.directory, resumed.details.evidence.reference, f.args.task);
  assert.equal(record.args.previousAttempt, previousAttempt);
  assert.equal(record.args.input, retry.input);
  assert.equal(record.result.conductor.review, null);
  assert.equal(record.result.conductor.checks[0].status, "PASSED");
  assert.deepEqual(record.args.checks, original.args.checks);
  assert.deepEqual(record.args.deliveryContext.obligations, original.args.deliveryContext.obligations);
});

test("a productive checkpoint resumes before escalation when the caller extends the limit", integration, async t => {
  const f = await fixture(t);
  process.env.REVIEW_FIXTURE_STATUS = "INDETERMINATE";
  process.env.REVIEW_FIXTURE_REASON = "LIMIT_EXCEEDED";
  process.env.REVIEW_FIXTURE_CHECKPOINT = "1";
  const first = await executeAndCheckpoint({ ...f.args, reviewModel: "weak/a", reviewEscalationModels: ["strong/b"] }, f.context);
  const retry = { previousAttempt: first.evidence.reference, input: '{"operations":[]}', reviewMaxTurns: 25 };
  assert.equal((await hydrateContinuation({ ...retry, reviewResume: false }, f.context)).reviewResume, false);
  delete process.env.REVIEW_FIXTURE_CHECKPOINT;
  process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
  const final = await executeAndCheckpoint(retry, f.context, { invokeConductor: f.finalCommand });
  assert.equal(final.status, "PASSED", JSON.stringify(final).slice(0, 600));
  assert.match(await readFile(path.join(f.directory, ".git/trace"), "utf8"), /resumed/);
  const record = await authenticateTaskEvidence(f.directory, final.evidence.reference, f.args.task);
  assert.equal(record.args.reviewModel, "weak/a");
  assert.ok(record.args.reviewResumeDigest);
});

test("remediation supplies a fresh scope without carrying approvals across edits", integration, async t => {
  const f = await fixture(t);
  const log = path.join(f.directory, ".git", "review-requests");
  process.env.REVIEW_FIXTURE_REQUEST_LOG = log;
  process.env.REVIEW_FIXTURE_PATH = "source.txt";
  t.after(() => { delete process.env.REVIEW_FIXTURE_PATH; });
  process.env.REVIEW_FIXTURE_STATUS = "CHANGES_REQUESTED";
  const first = await executeAndCheckpoint(f.args, f.context);
  process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
  const final = await executeAndCheckpoint({ previousAttempt: first.evidence.reference,
    input: JSON.stringify({ operations: [{ type:"edit_file", path:"source.txt",
      edits:[{oldText:"after",newText:"after correction"}] }] }) }, f.context, { invokeConductor:f.finalCommand });
  assert.equal(final.status, "PASSED", JSON.stringify(final).slice(0,600));
  const [, second] = await requestLog(log);
  assert.ok(second.context.includes("Remediation review."), second.context.slice(-600));
  assert.ok(second.obligations.some(o => o.id.startsWith("finding-")));
  assert.ok(second.obligations.some(o => o.id.startsWith("requirement:")));
});

test("dropping a repair note restarts automatic review but rejects a forced resume", integration, async t => {
  const f = await fixture(t);
  const check = { name: "environment check", command: [process.execPath, "-e", 'console.log("ready")'] };
  const first = await executeAndCheckpoint({ ...f.args, checks: [
    { ...check, command: ["pi-test-missing-shell-ENOENT"] }, ...f.args.checks,
  ] }, f.context);
  assert.equal(first.status, "BLOCKED");
  process.env.EXPECTED_REVIEW_REQUIREMENTS = "*";
  process.env.REVIEW_FIXTURE_STATUS = "INDETERMINATE";
  process.env.REVIEW_FIXTURE_REASON = "LIMIT_EXCEEDED";
  process.env.REVIEW_FIXTURE_CHECKPOINT = "1";
  const repaired = await executeAndCheckpoint({
    previousAttempt: first.evidence.reference, input: '{"operations":[]}',
    checks: [check, ...f.args.checks],
    contextUpdates: [{ kind: "repair_check", checkId: check.name, command: check.command,
      reason: "Invoke the same environment check directly with Node because the shell is missing" }],
  }, f.context);
  assert.equal(repaired.conductor?.review?.reason, "LIMIT_EXCEEDED", repaired.message);
  const retry = { previousAttempt: repaired.evidence.reference, input: '{"operations":[]}', reviewMaxTurns: 25 };
  delete process.env.REVIEW_FIXTURE_CHECKPOINT;
  process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
  const forced = await executeAndCheckpoint({ ...retry, reviewResume: true }, f.context);
  assert.equal(forced.reason, "REVIEW_RESUME_UNAVAILABLE", forced.message);
  assert.match(forced.message, /criteria or obligations changed/);
  assert.equal(forced.evidence, undefined);
  const fresh = await executeAndCheckpoint(retry, f.context, { invokeConductor: f.finalCommand });
  assert.equal(fresh.status, "PASSED", fresh.message);
  const record = await authenticateTaskEvidence(f.directory, fresh.evidence.reference, f.args.task);
  assert.equal(record.args.reviewResume, false);
  assert.equal(record.args.reviewResumeFrom, undefined);
  assert.equal(record.args.reviewResumeDigest, undefined);
  assert.doesNotMatch(await readFile(path.join(f.directory, ".git/trace"), "utf8"), /resumed/);
});

test("implementation commits checks-only evidence without a reviewer", integration, async t => {
  const f = await fixture(t);
  const reviewer = process.env.REVIEW_CLI_BIN;
  process.env.REVIEW_CLI_BIN = "/missing-review-cli";
  const invoke = createInvoker(deliveryTools(), { cwd: f.directory, validate: createValidator() });
  const result = (await invoke("execute_and_review", f.args)).details;
  assert.equal(result.stage, "COMMITTED", JSON.stringify(result));
  const record = await readEvidence(f.directory, result.evidence.reference);
  assert.equal(record.result.conductor.review, null);
  assert.equal(record.result.conductor.phase, "verification");
  assert.equal(record.request.commands.some(c => c.name === "review"), false);
  const validation = await authorizedFeatureChecks({
    featureId: "F", designRef: f.args.task.designRef, branch: "feature/automatic",
    featureBaseRef: f.base, headRef: result.nextBaseRef,
    buildCommand: [process.execPath, "-e", 'console.log("build passed")'],
    testCommand: [process.execPath, "-e", 'console.log("3 tests passed")'],
    testSuccessPattern: "3 tests passed",
  }, { cwd: f.directory });
  assert.equal(validation.status, "PASSED", JSON.stringify(validation));
  process.env.REVIEW_CLI_BIN = reviewer;
  process.env.EXPECTED_REVIEW_REQUIREMENTS = "*";
  process.env.REVIEW_FIXTURE_STATUS = "CHANGES_REQUESTED";
  const rejected = await reviewFeature(f.directory, "F");
  assert.equal(rejected.status, "changes requested");
  assert.equal(rejected.open.length, 1);
  process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
  process.env.REVIEW_FIXTURE_V2_GATE = "1";
  const reviewed = await reviewFeature(f.directory, "F");
  assert.equal(reviewed.status, "approved", JSON.stringify(reviewed));
  const feature = (await f.call("list")).feature;
  assert.equal(feature.validation.status, "checked");
  assert.deepEqual(feature.reviews, [rejected.reference, reviewed.reference]);
  assert.deepEqual(reviewed.open, []);
  const retained = await readFeatureEvidence(f.directory, reviewed.reference);
  assert.ok(retained.obligations.some(o => o.id === rejected.open[0].id));
  assert.equal(f.git("rev-parse", "HEAD"), result.nextBaseRef);
});

test("reviewed delivery batches corrections on the original graph and reviews the new head", integration, async t => {
  const f = await fixture(t);
  const invoke = createInvoker(deliveryTools(), { cwd: f.directory, validate: createValidator() });
  process.env.REVIEW_FIXTURE_STATUS = "CHANGES_REQUESTED";
  process.env.EXPECTED_REVIEW_REQUIREMENTS = "*";
  process.env.REVIEW_FIXTURE_V2_GATE = "1";
  const log = path.join(f.directory, ".git", "review-requests");
  process.env.REVIEW_FIXTURE_REQUEST_LOG = log;
  const outcome = await runReviewedDelivery(f.directory, "F", {
    checks: {
      buildCommand: [process.execPath, "-e", 'console.log("build passed")'],
      testCommand: [process.execPath, "-e", 'console.log("3 tests passed")'],
      testSuccessPattern: "3 tests passed",
    },
    async startSession({ prompt, task }) {
      if (!task) {
        const { reference, findings } = JSON.parse(prompt.split("\n").at(-1));
        assert.equal(findings.length, 1);
        await f.call("design-reopen", { payload: { reason: "Correct edge case" } });
        await f.call("add", { payload: [{
          id: "fix", title: "Correct edge case", objective: "Handle edge case",
          acceptance_criteria: ["Edge case handled"], requirements_rationale: "Supporting correction",
          dependencies: ["F"], context: "Verification: regression", origin: { kind: "review", reference },
        }] });
        await f.call("design-record", { task_id: "fix", payload: {
          summary: "Correct edge case", verification: "Focused regression",
          approval: "Within existing feature direction", disposition: "leaf",
        } });
        await f.call("design-finish");
        process.env.REVIEW_FIXTURE_STATUS = "APPROVED";
        return;
      }
      const args = { ...f.args, task, baseRef: f.git("rev-parse", "HEAD") };
      if (task.taskId === "fix") {
        assert.equal((await inspectDelivery(f.directory, "F")).assessment.status, "outdated");
        await f.call("start", { task_id: "fix" });
        delete args.requirements;
        args.input = JSON.stringify({ operations: [{ type: "edit_file", path: "source.txt",
          edits: [{ oldText: "after", newText: "corrected" }] }] });
      }
      const result = await invoke("execute_and_review", args);
      assert.equal(result.details?.stage, "COMMITTED", result.content[0].text);
    },
  });
  assert.equal(outcome.kind, "complete", JSON.stringify(outcome));
  assert.deepEqual(outcome.completed, ["F", "fix"]);
  assert.equal(outcome.assessment.status, "approved");
  const requests = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].base_ref, f.base);
  assert.equal(requests[1].head_ref, f.git("rev-parse", "HEAD"));
  assert.ok(requests[1].obligations.some(o => o.id.startsWith("finding-")));
});
