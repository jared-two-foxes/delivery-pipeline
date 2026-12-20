import {
  approveFeatureDirection,
  featureAuthorized,
} from "../../src/tools/scaffold/feature-authorization.mjs";
import { executeAndCheckpoint } from "../../src/tools/execute-and-review/delivery.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm, readdir, realpath } from "node:fs/promises";
import { workDirectory } from "../../src/lib/git/workspace.mjs";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "../../src/lib/git/tree.mjs";
import { snapshot } from "../../src/lib/git/snapshot.mjs";
import { readEvidence } from "../../src/lib/evidence/store.mjs";
import { executeAndReview, requestView } from "../helpers/conductor-v2.mjs";
import { spawnSync } from "node:child_process";
import { checkpointVerifiedTask } from "../../src/tools/checkpoint/scaffold.mjs";
import { scaffoldTasks } from "../../src/tools/scaffold/adapter.mjs";
import { designReference } from "../../src/lib/scaffold/contracts.mjs";
import { issueDesignRequirements } from "../../src/lib/scaffold/contracts.mjs";
import { authenticateIssueMutation } from "../../src/lib/verification/issue-mutation.mjs";
import { suspendIssue, resumeIssue } from "../../src/tools/execution-recovery/issue-recovery.mjs";
import { authenticateAttemptChain } from "../../src/lib/verification/attempt-chain.mjs";
import { reconcileExternalChanges } from "../../src/tools/execute-and-review/reconcile-attempt.mjs";
import { validateFeature } from "../../src/tools/feature-validation/feature.mjs";
import {
  prepareIssueHandoff,
  inspectIssueHandoff,
  inspectIssueAttempt,
} from "../../src/tools/execution-recovery/issue-context.mjs";
import { verifyHistory } from "../../src/lib/verification/history.mjs";
import { recordTaskRequirementEvidence } from "../helpers/requirement-evidence.mjs";
import { plannedRequirementEvidence } from "../../src/tools/checkpoint/requirement-evidence.mjs";
const hasScaffold = spawnSync("scaffold", ["--help"], { encoding: "utf8" }).status === 0;
const integration = { skip: !hasScaffold && "Real Scaffold (schema 3) is not on PATH" };
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "pi-issues-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  const g = (...args) => git(dir, args);
  g("config", "user.name", "Test");
  g("config", "user.email", "test@example.invalid");
  g("config", "core.autocrlf", "false");
  g("config", "core.excludesfile", "");
  await writeFile(path.join(dir, ".gitignore"), ".scaffold/\n");
  await writeFile(path.join(dir, "source.txt"), "base\n");
  g("add", ".");
  g("commit", "-qm", "baseline");
  g("switch", "-qc", "feature/issues");
  const base = g("rev-parse", "HEAD"),
    designRef = designReference(
      "User ticket: preserve behavior. Baseline " + base,
    );
  const scaffoldOptions = {};
  const call = async (operation, extra = {}) => {
    if (operation === "start") {
      const feature = (await call("list")).feature;
      if (feature.workflow.phase === "implement" && !feature.direction) {
        const approved = await approveFeatureDirection({ featureId: "F" }, { directory: dir }, { confirm: async () => true });
        assert.equal(approved.ok, true, JSON.stringify(approved));
      }
    }
    const r = await scaffoldTasks(
      { operation, feature_id: "F", ...extra },
      { directory: dir },
      { ...scaffoldOptions, authorizeIssueMutation: authenticateIssueMutation },
    );
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.data;
  };
  await call("init", {
    payload: {
      id: "F",
      title: "Ticket",
      objective: "Preserve behavior",
      requirements: [{ id: "R1", text: "Behavior works" }],
      design_ref: designRef,
      context: "User ticket: preserve behavior. Baseline " + base,
      baseline: base,
      branch: "feature/issues",
    },
  });
  const approve = async (id, parent = false) =>
    call("design-record", {
      task_id: id,
      payload: {
        summary: "Approved solution " + id,
        verification: "Regression tests for " + id,
        approval: "User confirmed design " + id,
        disposition: parent ? "decomposed" : "leaf",
      },
    });
  const add = async (parent, ids) =>
    call("decompose", {
      task_id: parent,
      payload: ids.map((id) => ({
        id,
        title: id,
        objective: "Deliver " + id,
        acceptance_criteria: ["Verified " + id],
        requirements: [{ id: "R1", roles: ["contribute", "verify"] }],
        dependencies: [],
        context: "Verification: focused regression",
        origin: { kind: "design", reference: "F" },
      })),
    });
  const binding = (id) => ({ featureId: "F", taskId: id, designRef });
  const scope = (id) => ({
    task: binding(id),
    featureBaseRef: base,
    branch: "feature/issues",
    defaultBranch: "main",
    protectedBranches: [],
  });
  const args = async (id) => ({
    task: binding(id),
    baseRef: g("rev-parse", "HEAD"),
    input: '{"operations":[]}',
    requirements:
      (await call("list")).feature.tasks[id].acceptance_criteria.join("\n") +
      issueDesignRequirements((await call("list")).feature.tasks[id]),
    checks: [
      { name: "build", command: ["build"] },
      { name: "test", command: ["test"] },
    ],
  });
  async function run(
    a,
    status = "PASSED",
    change = async () => {},
    finding = "Missing prerequisite and regression",
  ) {
    return executeAndReview(
      a,
      { directory: dir },
      {
        scaffoldOptions,
        invokeConductor: async (json) => {
          await change();
          const request = JSON.parse(json),
            boundary = JSON.parse(request.checks[1].args[1]);
          await writeFile(boundary.output, JSON.stringify(await snapshot(dir)));
          return {
            code: status === "PASSED" ? 0 : 2,
            stdout: JSON.stringify({
              schema: "fixture.delivery-outcome/v1",
              status,
              phase: "review",
              execution: { success: true },
              checks: ["build", "test"].map((name) => ({ name, exit_code: 0 })),
              review: {
                status: status === "PASSED" ? "APPROVED" : "CHANGES_REQUESTED",
                findings: status === "PASSED" ? [] : [{ message: finding }],
              },
            }),
          };
        },
      },
    );
  }
  async function finish(id, a, change, checkpointOptions = {}) {
    if (!a) {
      await call("start", { task_id: id });
      a = await args(id);
    }
    const r = await run(a, "PASSED", change);
    assert.equal(r.status, "PASSED", JSON.stringify(r));
    await recordTaskRequirementEvidence(dir, "F", id, r.evidence.reference);
    await call("complete", {
      task_id: id,
      payload: {
        feature_id: "F",
        task_id: id,
        source: "delivery-pipeline",
        result: "PASSED",
        reference: r.evidence.reference,
        summary: "Checks and review passed",
      },
    });
    const c = await checkpointVerifiedTask(
      {
        ...scope(id),
        evidenceRef: r.evidence.reference,
        authorizationMode: "manual",
      },
      { directory: dir },
      { scaffoldOptions, authorize: async () => true, ...checkpointOptions },
    );
    if (!checkpointOptions.interrupt)
      assert.equal(c.ok, true, JSON.stringify(c));
    return { ...c, evidenceRef: r.evidence.reference };
  }
  const options = { scaffoldOptions, authorize: async () => true };
  return {
    dir,
    g,
    base,
    call,
    approve,
    add,
    binding,
    scope,
    args,
    run,
    finish,
    options,
  };
}

test(
  "full downward design then upward implementation has one checkpoint per issue including empty parents",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.add("F", ["api"]);
    await f.approve("F", true);
    await f.add("api", ["types"]);
    await f.approve("api", true);
    await f.approve("types");
    const early = await f.run({
      task: f.binding("types"),
      baseRef: f.base,
      input: '{"operations":[]}',
      requirements: "unapproved",
      checks: [
        { name: "build", command: ["build"] },
        { name: "test", command: ["test"] },
      ],
    });
    assert.equal(early.status, "BLOCKED");
    await f.call("design-finish");
    await f.finish("types", null, () =>
      writeFile(path.join(f.dir, "types.txt"), "implemented\n"),
    );
    await f.finish("api");
    await f.finish("F");
    const feature = (await f.call("list")).feature;
    verifyHistory(f.dir, feature, { head: f.g("rev-parse", "HEAD") });
    assert.deepEqual(
      feature.history.map((s) => s.task_id),
      ["types", "api", "F"],
    );
    assert.equal(f.g("rev-list", "--count", f.base + "..HEAD"), "3");
    assert.equal((await f.call("select")).context, null);
  },
);

test(
  "persisted criteria and multiline design reach review and receipts without caller transcription",
  integration,
  async (t) => {
    const f = await fixture(t);
    const criteria = [
      "Record resource_type='quote'",
      "Guard INSERT/UPDATE/DELETE",
    ];
    const constraints = ["Preserve 'quote'\nwith actual newlines"];
    await f.call("decompose", {
      task_id: "F",
      payload: [
        {
          id: "leaf",
          title: "leaf",
          objective: "Deliver leaf",
          acceptance_criteria: criteria,
          requirements: [{ id: "R1", roles: ["contribute", "verify"] }],
          constraints,
          dependencies: [],
          context: "Focused check",
          origin: { kind: "design", reference: "F" },
        },
      ],
    });
    await f.approve("F", true);
    await f.call("design-record", {
      task_id: "leaf",
      payload: {
        summary: "First line\nSecond line\r\nThird line",
        verification: "Check quotes / slashes\nand coverage",
        approval: "Delegated authority",
        disposition: "leaf",
      },
    });
    await f.call("design-finish");
    await f.call("start", { task_id: "leaf" });
    const a = {
      ...(await f.args("leaf")),
      requirements: "Additional interface to preserve",
    };
    const original = a.requirements;
    const result = await f.run(a, "NEEDS_DESIGN");
    assert.equal(result.status, "NEEDS_DESIGN", JSON.stringify(result));
    assert.equal(a.requirements, original, "caller input is not mutated");
    const receipt = await readEvidence(f.dir, result.evidence.reference);
    const issue = (await f.call("list")).feature.tasks.leaf;
    for (const text of [
      ...criteria,
      ...constraints,
      issueDesignRequirements(issue),
      original,
    ])
      assert.ok(receipt.args.requirements.includes(text), JSON.stringify(text));
    assert.ok(
      (await requestView(receipt.request)).review.requirements.includes(
        issueDesignRequirements(issue),
      ),
    );
    const stripped = await f.run(
      { previousAttempt: result.evidence.reference, input: a.input },
      "NEEDS_DESIGN",
    );
    assert.equal(
      stripped.status,
      "NEEDS_DESIGN",
      "original scope is inherited without caller transcription",
    );
    const exact = await inspectIssueAttempt(
      { reference: stripped.evidence.reference },
      { directory: f.dir },
    );
    assert.equal(exact.ok, true);
    const retried = await f.run(
      { ...exact.continuation, input: a.input },
      "NEEDS_DESIGN",
    );
    assert.equal(retried.evidence.attempt, 3);
    for (const text of [...criteria, ...constraints, original])
      assert.ok(
        (
          await readEvidence(f.dir, retried.evidence.reference)
        ).args.requirements.includes(text),
      );
  },
);

test(
  "native prechecks distinguish wrong branch, malformed/stale design and missing approval",
  integration,
  async (t) => {
    const f = await fixture(t),
      context = { directory: f.dir };
    await f.approve("F");
    await f.call("design-finish");
    const a = {
      ...(await f.args("F")),
      checkpoint: { defaultBranch: "main", protectedBranches: [] },
    };
    const run = (patch) =>
      executeAndCheckpoint({ ...a, ...patch }, context, {
        ...f.options,
        invokeConductor: async () => {
          assert.fail("precheck must not launch commands");
        },
      });
    // Scaffold refuses `start` without an approval; the precheck reports it first.
    assert.match(
      (await run({})).message,
      /Approve the overall feature direction once/,
    );
    f.g("switch", "main");
    const approval = await approveFeatureDirection(
      { featureId: "F" },
      context,
      f.options,
    );
    assert.match(approval.message, /current main, expected feature\/issues/);
    assert.match((await run({})).message, /Feature branch mismatch/);
    f.g("switch", "feature/issues");
    for (const [designRef, message] of [
      [a.task.designRef.slice(0, -1), /71 characters total/],
      ["sha256:" + "a".repeat(64), /task.designRef mismatch/],
    ]) {
      const blocked = await run({ task: { ...a.task, designRef } });
      assert.match(blocked.message, message);
      assert.ok(blocked.message.includes(a.task.designRef));
    }
  },
);

test(
  "review discovery parks staged and untracked work, designs child, checkpoints it and resumes attempt four",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    let a = await f.args("F"),
      latest;
    for (let n = 1; n <= 3; n++) {
      const r = await f.run(a, "NEEDS_DESIGN", async () => {
        await writeFile(path.join(f.dir, "source.txt"), "partial parent\n");
        f.g("add", "source.txt");
        await writeFile(path.join(f.dir, "new.txt"), "untracked parent\n");
      });
      assert.equal(r.evidence.attempt, n);
      latest = r.evidence.reference;
      a = { previousAttempt: latest, input: a.input };
    }
    const original = await snapshot(f.dir);
    const denied = await suspendIssue(
      {
        ...f.scope("F"),
        previousAttempt: latest,
        reason: "Missing prerequisite",
      },
      { directory: f.dir },
      { ...f.options, authorize: async () => false },
    );
    assert.equal(denied.status, "BLOCKED");
    assert.deepEqual(await snapshot(f.dir), original);
    const parked = await suspendIssue(
      {
        ...f.scope("F"),
        previousAttempt: latest,
        reason: "Missing prerequisite",
      },
      { directory: f.dir },
      f.options,
    );
    assert.equal(parked.status, "DESIGN", JSON.stringify(parked));
    assert.equal(parked.consumedAttempts, 3);
    assert.equal((await snapshot(f.dir)).clean, true);
    assert.equal(f.g("rev-parse", "HEAD"), f.base);
    await f.add("F", ["prerequisite"]);
    await f.approve("F", true);
    await f.approve("prerequisite");
    await f.call("design-finish");
    await f.finish("prerequisite", null, () =>
      writeFile(path.join(f.dir, "prerequisite.txt"), "prerequisite\n"),
    );
    const resumed = await resumeIssue(
      { ...f.scope("F"), suspensionRef: parked.suspensionRef },
      { directory: f.dir },
      f.options,
    );
    assert.equal(resumed.status, "READY", JSON.stringify(resumed));
    assert.equal(resumed.consumedAttempts, 3);
    assert.equal(
      await readFile(path.join(f.dir, "source.txt"), "utf8"),
      "partial parent\n",
    );
    assert.equal(
      await readFile(path.join(f.dir, "new.txt"), "utf8"),
      "untracked parent\n",
    );
    assert.match(f.g("diff", "--cached"), /partial parent/);
    assert.match(
      (await readEvidence(f.dir, resumed.handoffRef)).args.requirements,
      /Missing prerequisite and regression/,
    );
    assert.deepEqual(resumed.resume, { previousAttempt: resumed.handoffRef });
    await f.call("start", { task_id: "F" });
    const bypass = await f.run(await f.args("F"));
    assert.equal(bypass.status, "BLOCKED");
    const c = await f.finish("F", {
      ...resumed.resume,
      input: '{"operations":[]}',
    });
    const receipt = await readEvidence(f.dir, c.evidenceRef);
    assert.equal(receipt.attempt, 4);
    // The redesign moved R1 from the childless root to its new child, so F now holds no role for it.
    // Attempts 1-3 reviewed F as R1's contributor and verifier; attempt 4 reviews Scaffold's current
    // mapping (R1 deferred to the child) and retains the change, so the task recovers instead of being
    // refused forever with REQUIREMENT_SCOPE_CHANGED.
    const third = await readEvidence(f.dir, latest);
    assert.deepEqual(third.args.deliveryContext.contractItems.filter((i) => i.requirement).map((i) => [i.id, i.roles]),
      [["requirement:R1", ["contribute", "verify"]]]);
    assert.deepEqual(receipt.args.deliveryContext.contractItems.filter((i) => i.requirement).map((i) => [i.id, i.roles]),
      [["requirement:R1", []]]);
    assert.equal(receipt.args.deliveryContext.updates.filter((u) => u.kind === "revise_requirements").length, 1);
    assert.equal(receipt.args.deliveryContext.original, third.args.deliveryContext.original);
    const listed = (await f.call("list")).feature;
    await assert.rejects(plannedRequirementEvidence(f.dir, listed, third, latest), /REQUIREMENT_SCOPE_CHANGED/);
    assert.deepEqual(await plannedRequirementEvidence(f.dir, listed, receipt, c.evidenceRef), []);
    const chain = await authenticateAttemptChain(
      f.dir,
      c.evidenceRef,
      f.binding("F"),
    );
    assert.deepEqual(
      chain.records.map((r) => r.attempt),
      [1, 2, 3, 3, 4],
    );
    assert.match(f.g("stash", "list"), /Pi issue suspension/);
    const feature = (await f.call("list")).feature;
    verifyHistory(f.dir, feature, { head: c.commit });
    assert.deepEqual(
      feature.history.map((s) => s.task_id),
      ["prerequisite", "F"],
    );
  },
);

test(
  "conflicting prerequisite changes block restoration and retain saved source and attempt history",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    const r = await f.run(await f.args("F"), "NEEDS_DESIGN", () =>
      writeFile(path.join(f.dir, "source.txt"), "parent change\n"),
    );
    const parked = await suspendIssue(
      {
        ...f.scope("F"),
        previousAttempt: r.evidence.reference,
        reason: "Prerequisite conflict",
      },
      { directory: f.dir },
      f.options,
    );
    assert.equal(parked.status, "DESIGN", JSON.stringify(parked));
    await f.add("F", ["fix"]);
    await f.approve("F", true);
    await f.approve("fix");
    await f.call("design-finish");
    await f.finish("fix", null, () =>
      writeFile(path.join(f.dir, "source.txt"), "incompatible child change\n"),
    );
    const before = await snapshot(f.dir);
    const resumed = await resumeIssue(
      { ...f.scope("F"), suspensionRef: parked.suspensionRef },
      { directory: f.dir },
      f.options,
    );
    assert.equal(resumed.status, "BLOCKED");
    assert.deepEqual(await snapshot(f.dir), before);
    const saved = await readEvidence(f.dir, parked.suspensionRef);
    assert.equal(
      f.g("show", saved.suspension.sourceCommit + ":source.txt"),
      "parent change",
    );
    assert.equal(saved.attempt, 1);
    assert.match(f.g("stash", "list"), /Pi issue suspension/);
  },
);

test(
  "interrupted parking and restore recover the same saved work without duplicate stash or attempt reset",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    const r = await f.run(await f.args("F"), "NEEDS_DESIGN", () =>
      writeFile(path.join(f.dir, "new.txt"), "saved untracked\n"),
    );
    const interrupt = (target) => ({
      ...f.options,
      interrupt: async (stage) => {
        if (stage === target)
          throw new Error("Simulated interruption " + stage);
      },
    });
    const a = {
      ...f.scope("F"),
      previousAttempt: r.evidence.reference,
      reason: "Design discovery",
    };
    const killed = await suspendIssue(
      a,
      { directory: f.dir },
      interrupt("afterStash"),
    );
    assert.equal(killed.status, "BLOCKED");
    assert.ok(killed.suspensionRef);
    assert.equal((await snapshot(f.dir)).clean, true);
    const parked = await suspendIssue(
      { ...a, suspensionRef: killed.suspensionRef },
      { directory: f.dir },
      f.options,
    );
    assert.equal(parked.status, "DESIGN", JSON.stringify(parked));
    assert.equal(f.g("stash", "list", "--format=%H").split("\n").length, 1);
    await f.approve("F");
    await f.call("design-finish");
    const b = { ...f.scope("F"), suspensionRef: parked.suspensionRef };
    const restored = await resumeIssue(
      b,
      { directory: f.dir },
      interrupt("afterRestore"),
    );
    assert.equal(restored.status, "BLOCKED");
    assert.equal(
      await readFile(path.join(f.dir, "new.txt"), "utf8"),
      "saved untracked\n",
    );
    const unpinned = await resumeIssue(
      b,
      { directory: f.dir },
      interrupt("afterHandoffRetention"),
    );
    assert.equal(unpinned.status, "BLOCKED");
    assert.ok(unpinned.handoffRef, JSON.stringify(unpinned));
    const resumed = await resumeIssue(
      { ...b, handoffRef: unpinned.handoffRef },
      { directory: f.dir },
      f.options,
    );
    assert.equal(resumed.status, "READY", JSON.stringify(resumed));
    assert.equal(resumed.consumedAttempts, 1);
    await f.call("start", { task_id: "F" });
    const c = await f.finish("F", {
      ...resumed.resume,
      input: '{"operations":[]}',
    });
    assert.equal((await readEvidence(f.dir, c.evidenceRef)).attempt, 2);
  },
);

test(
  "phase and provenance checks cannot be bypassed by an unbound attempt or forged lifecycle handoff",
  integration,
  async (t) => {
    const f = await fixture(t);
    let called = false;
    const unbound = await executeAndReview(
      {
        baseRef: f.base,
        input: '{"operations":[]}',
        requirements: "Bypass graph",
        checks: [
          { name: "build", command: ["build"] },
          { name: "test", command: ["test"] },
        ],
      },
      { directory: f.dir },
      {
        invokeConductor: async () => {
          called = true;
          throw new Error("must not run");
        },
      },
    );
    assert.equal(unbound.status, "BLOCKED");
    assert.equal(called, false);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    const before = await snapshot(f.dir);
    const reopen = {
      operation: "design-reopen",
      feature_id: "F",
      task_id: "F",
      payload: {
        reason: "Fake",
        reference: "sha256:" + "a".repeat(64),
      },
    };
    const unguarded = await scaffoldTasks(
      reopen,
      { directory: f.dir },
      f.options.scaffoldOptions,
    );
    assert.equal(unguarded.ok, false);
    assert.match(unguarded.message, /requires delivery authorization/);
    const forged = await scaffoldTasks(
      reopen,
      { directory: f.dir },
      {
        ...f.options.scaffoldOptions,
        authorizeIssueMutation: authenticateIssueMutation,
      },
    );
    assert.equal(forged.ok, false);
    assert.deepEqual(await snapshot(f.dir), before);
    assert.equal((await f.call("list")).feature.workflow.phase, "implement");
    // A same-tree failure consumes budget even if a caller omits its receipt.
    const first = await f.run(await f.args("F"), "NEEDS_DESIGN");
    assert.equal(first.evidence.attempt, 1);
    const reset = await f.run(await f.args("F"));
    assert.equal(reset.status, "BLOCKED");
  },
);

test(
  "final review findings return to the same graph and full feature validation includes issue contracts",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.finish("F", null, () =>
      writeFile(path.join(f.dir, "result.txt"), "initial implementation\n"),
    );
    const root = (await f.call("list")).feature.tasks.F;
    const outside = await mkdtemp(path.join(tmpdir(), "pi-issue-review-"));
    t.after(() => rm(outside, { recursive: true, force: true }));
    const script = path.join(outside, "review.cjs");
    async function reviewer(status) {
      await writeFile(
        script,
        `const fs=require('node:fs'); const args=process.argv.slice(2); const req=JSON.parse(fs.readFileSync(args[args.indexOf('--request')+1],'utf8')); const requirements=fs.readFileSync(req.requirements,'utf8');
const obligations=[];
for(const line of requirements.split('\\n')) {
 if(line.startsWith('[{"id":')) for(const task of JSON.parse(line)) obligations.push(...(task.deliveryContext?.obligations??[]));
 if(line.startsWith('Persisted feature obligations: ')) obligations.push(...JSON.parse(line.slice('Persisted feature obligations: '.length)));
 if(line.startsWith('Requirement obligations: ')) obligations.push(...JSON.parse(line.slice('Requirement obligations: '.length)));
}
const obligation_assessments=[...new Set(obligations.map(o=>o.id))].map(id=>({obligation_id:id,disposition:'verified',evidence:'Independent fixture inspected the correction and integration regressions'}));
 if (!requirements.includes('Approved solution F')) process.exit(9); console.log(JSON.stringify({schema:'review.result/v1',obligation_assessments,status:${JSON.stringify(status)},reason:'REVIEW_COMPLETED',review_id:'issue-feature-review',completed_at:'2026-10-29T00:00:00Z',findings:${status === "APPROVED" ? "[]" : "[{blocking:true,severity:'high',message:'Integration edge case missing'}]"}})); process.exit(${status === "APPROVED" ? 0 : 1});`,
      );
    }
    const validate = () =>
      validateFeature(
        {
          featureId: "F",
          designRef: f.binding("F").designRef,
          featureBaseRef: f.base,
          branch: "feature/issues",
          headRef: f.g("rev-parse", "HEAD"),
          buildCommand: [process.execPath, "-e", 'console.log("build passed")'],
          testCommand: [
            process.execPath,
            "-e",
            'console.log("test result: ok. 3 passed; 0 failed")',
          ],
          testSuccessPattern: "3 passed",
          review: { maxTurns: 3 },
        },
        { directory: f.dir },
        {
          ...f.options,
          reviewOptions: { executable: process.execPath, prefixArgs: [script] },
        },
      );
    await reviewer("CHANGES_REQUESTED");
    const failed = await validate();
    assert.equal(failed.status, "NEEDS_DESIGN", JSON.stringify(failed));
    await f.call("design-reopen", {
      payload: { reason: "Integration review finding" },
    });
    await f.call("add", {
      payload: [
        {
          id: "review-fix",
          title: "Integration correction",
          objective: "Handle edge case",
          acceptance_criteria: ["Edge case handled"],
          requirements_rationale: "Supporting correction found in review",
          dependencies: ["F"],
          context: "Verification: regression",
          origin: { kind: "review", reference: failed.evidenceRef },
        },
      ],
    });
    await f.approve("review-fix");
    await f.call("design-finish");
    await f.finish("review-fix", null, () =>
      writeFile(path.join(f.dir, "edge.txt"), "edge case handled\n"),
    );
    await reviewer("APPROVED");
    const passed = await validate();
    assert.equal(passed.status, "PASSED", JSON.stringify(passed));
    const feature = (await f.call("list")).feature;
    assert.equal(feature.validation.status, "verified");
    assert.deepEqual(feature.tasks.F, root);
    assert.deepEqual(
      feature.validation.history
        .filter((h) => h.event === "finished")
        .map((h) => h.result.status),
      ["NEEDS_DESIGN", "PASSED"],
    );
  },
);

test(
  "pending checkpoint authenticates the exact original subset index and rejects later staging changes",
  integration,
  async (t) => {
    for (const mutate of [false, true]) {
      const f = await fixture(t);
      await f.approve("F");
      await f.call("design-finish");
      const failed = await f.finish(
        "F",
        null,
        async () => {
          await writeFile(path.join(f.dir, "source.txt"), "verified staged\n");
          f.g("add", "source.txt");
          await writeFile(path.join(f.dir, "other.txt"), "verified unstaged\n");
        },
        {
          interrupt: async (stage) => {
            if (stage === "afterCommit") throw new Error("interrupted");
          },
        },
      );
      assert.equal(failed.ok, false);
      const head = f.g("rev-parse", "HEAD");
      if (mutate) {
        f.g("read-tree", f.base);
        f.g("add", "other.txt");
      }
      const index = f.g("write-tree");
      const retried = await checkpointVerifiedTask(
        {
          ...f.scope("F"),
          evidenceRef: failed.evidenceRef,
          authorizationMode: "manual",
        },
        { directory: f.dir },
        f.options,
      );
      assert.equal(retried.ok, !mutate, JSON.stringify(retried));
      assert.equal(f.g("rev-parse", "HEAD"), head);
      if (mutate) assert.equal(f.g("write-tree"), index);
      else
        assert.equal(
          (await f.call("list")).feature.tasks.F.checkpoint.commit,
          head,
        );
    }
  },
);

test(
  "started issue with no receipts returns to design without consuming an attempt",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    const parked = await suspendIssue(
      { ...f.scope("F"), reason: "Precheck discovery before first attempt" },
      { directory: f.dir },
      f.options,
    );
    assert.equal(parked.status, "DESIGN", JSON.stringify(parked));
    assert.equal(parked.consumedAttempts, 0);
    await f.approve("F");
    await f.call("design-finish");
    const resumed = await resumeIssue(
      { ...f.scope("F"), suspensionRef: parked.suspensionRef },
      { directory: f.dir },
      f.options,
    );
    assert.equal(resumed.status, "READY", JSON.stringify(resumed));
    assert.equal(resumed.consumedAttempts, 0);
    const capsule = await prepareIssueHandoff(
      { featureId: "F", taskId: "F" },
      { directory: f.dir },
      f.options,
    );
    assert.equal(capsule.applicable, true, JSON.stringify(capsule));
    const revision = (await f.call("list")).feature.task_revision;
    await f.call("start", { task_id: "F" });
    assert.ok((await f.call("list")).feature.task_revision > revision);
    assert.equal(
      (
        await inspectIssueHandoff(
          { reference: capsule.reference },
          { directory: f.dir },
          f.options,
        )
      ).applicable,
      false,
    );
    // Context must refresh, but the execution handoff is still authentic after start.
    const continuation = await inspectIssueAttempt(
      { reference: resumed.handoffRef },
      { directory: f.dir },
    );
    assert.equal(continuation.ok, true, JSON.stringify(continuation));
    assert.equal(continuation.matches_source, true);
    const refreshed = await prepareIssueHandoff(
      { featureId: "F", taskId: "F" },
      { directory: f.dir },
      f.options,
    );
    assert.equal(refreshed.applicable, true, JSON.stringify(refreshed));
    assert.deepEqual(resumed.resume, {});
    assert.equal(continuation.continuation, undefined);
    const bypass = await f.run({ previousAttempt: resumed.handoffRef, input: '{"operations":[]}' });
    assert.equal(bypass.reason, "CONTINUATION_CONTEXT_INVALID");
    const c = await f.finish("F", {
      ...await f.args("F"),
      requirements: "Keep the restored baseline.",
    });
    const first = await readEvidence(f.dir, c.evidenceRef);
    assert.equal(first.attempt, 1);
    assert.equal(first.args.previousAttempt, resumed.handoffRef);
    assert.match(first.args.requirements, /Keep the restored baseline/);
    const chain = await authenticateAttemptChain(
      f.dir,
      c.evidenceRef,
      f.binding("F"),
    );
    assert.deepEqual(
      chain.records.map((r) => r.attempt),
      [0, 1],
    );
  },
);

test(
  "zero-attempt suspension rejects dirty source and hidden consumed attempts",
  integration,
  async (t) => {
    for (const receipt of [false, true]) {
      const f = await fixture(t);
      await f.approve("F");
      await f.call("design-finish");
      await f.call("start", { task_id: "F" });
      if (receipt) await f.run(await f.args("F"), "NEEDS_DESIGN");
      else
        await writeFile(path.join(f.dir, "source.txt"), "unretained edits\n");
      const before = await snapshot(f.dir);
      const r = await suspendIssue(
        { ...f.scope("F"), reason: "Missing receipt" },
        { directory: f.dir },
        f.options,
      );
      assert.equal(r.status, "BLOCKED");
      assert.deepEqual(await snapshot(f.dir), before);
      assert.equal((await f.call("list")).feature.workflow.phase, "implement");
    }
  },
);

test(
  "scoped handoff survives fresh module load and detects graph, source and receipt changes",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    const args = {
      featureId: "F",
      taskId: "F",
      notes: {
        next_action: "Inspect source then request execution approval",
        source_locations: ["source.txt"],
        open_questions: [],
      },
    };
    const before = await snapshot(f.dir),
      tasksBefore = (await f.call("list")).feature.tasks;
    const saved = await prepareIssueHandoff(
      args,
      { directory: f.dir },
      f.options,
    );
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.applicable, true);
    assert.equal(
      (
        await inspectIssueHandoff(
          { featureId: "F", taskId: "F" },
          { directory: f.dir },
          f.options,
        )
      ).reference,
      saved.reference,
    );
    assert.equal(saved.handoff.attempt, null);
    assert.equal(
      saved.handoff.capsule.issue.design.summary,
      "Approved solution F",
    );
    assert.deepEqual(await snapshot(f.dir), before);
    // The handoff is an artifact; the task graph is untouched.
    assert.deepEqual((await f.call("list")).feature.tasks, tasksBefore);
    const fresh =
      await import("../../src/tools/execution-recovery/issue-context.mjs?fresh");
    assert.equal(
      (
        await fresh.inspectIssueHandoff(
          { reference: saved.reference },
          { directory: f.dir },
          f.options,
        )
      ).applicable,
      true,
    );
    f.g("switch", "-qc", "feature/other");
    assert.equal(
      (
        await inspectIssueHandoff(
          { reference: saved.reference },
          { directory: f.dir },
          f.options,
        )
      ).applicable,
      false,
    );
    f.g("switch", "feature/issues");
    await writeFile(path.join(f.dir, "source.txt"), "changed\n");
    const stale = await inspectIssueHandoff(
      { reference: saved.reference },
      { directory: f.dir },
      f.options,
    );
    assert.equal(stale.applicable, false);
    assert.equal(stale.handoff, undefined);
    await writeFile(path.join(f.dir, "source.txt"), "base\n");
    await f.call("start", { task_id: "F" });
    assert.equal(
      (
        await inspectIssueHandoff(
          { reference: saved.reference },
          { directory: f.dir },
          f.options,
        )
      ).applicable,
      false,
    );
    const active = await prepareIssueHandoff(
      args,
      { directory: f.dir },
      f.options,
    );
    const failed = await f.run(await f.args("F"), "NEEDS_DESIGN");
    assert.equal(
      (
        await inspectIssueHandoff(
          { reference: active.reference },
          { directory: f.dir },
          f.options,
        )
      ).applicable,
      false,
    );
    const updated = await prepareIssueHandoff(
      args,
      { directory: f.dir },
      f.options,
    );
    assert.equal(updated.applicable, true, JSON.stringify(updated));
    assert.equal(updated.handoff.attempt.consumed_attempts, 1);
    assert.match(
      updated.handoff.attempt.latest_findings[0].message,
      /Missing prerequisite/,
    );
    const exact = await inspectIssueAttempt(
      { reference: failed.evidence.reference },
      { directory: f.dir },
    );
    assert.equal(exact.ok, true);
    assert.equal(exact.continuation.input, undefined);
    assert.ok(
      exact.review_context.original.includes((await f.args("F")).requirements),
    );
    assert.equal(exact.matches_source, true);
    // Handoffs are scratch files under .scaffold/work, authenticated by their digest.
    const dir = workDirectory(await realpath(f.dir), "handoffs");
    const file = path.join(dir, updated.reference.split(":").at(-1) + ".json");
    await writeFile(file, "{}");
    assert.equal(
      (
        await inspectIssueHandoff(
          { reference: updated.reference },
          { directory: f.dir },
          f.options,
        )
      ).ok,
      false,
    );
  },
);

test(
  "scoped selection matches internal full selection and mutation acknowledgements omit full graph",
  integration,
  async (t) => {
    const f = await fixture(t);
    assert.equal(
      (await f.call("design-select")).context.issue.id,
      (await f.call("list")).feature.workflow.root_id,
    );
    assert.equal((await f.call("select")).context, null);
    await f.approve("F");
    await f.call("design-finish");
    assert.equal(
      (await f.call("select")).context.issue.id,
      (await f.call("list")).feature.workflow.root_id,
    );
    const { compactMutation } =
      await import("../../src/tools/scaffold/compact-mutation.mjs");
    const approved = await approveFeatureDirection({ featureId: "F" }, { directory: f.dir }, { confirm: async () => true });
    assert.equal(approved.ok, true, JSON.stringify(approved));
    const result = await scaffoldTasks(
      { operation: "start", feature_id: "F", task_id: "F" },
      { directory: f.dir },
      f.options.scaffoldOptions,
    );
    assert.equal(compactMutation(result).data.status, "in_progress");
    assert.equal(compactMutation(result).data.schema_version, 3);
    assert.equal(compactMutation(result).data.task, undefined);
    assert.equal(compactMutation(result).data.feature, undefined);
    const scope = await f.call("issue", { task_id: "F" });
    assert.equal(scope.context.issue.history, undefined);
  },
);

test(
  "operator clean blocks active Pi execution and checkpoint; recreated feature rejects old approval and receipt",
  integration,
  async (t) => {
    const f = await fixture(t);
    const context = { directory: f.dir };
    const options = { scaffoldOptions: f.options.scaffoldOptions };
    await f.approve("F");
    await f.call("design-finish");
    const approved = await approveFeatureDirection(
      { featureId: "F" }, context, { ...options, confirm: async () => true },
    );
    assert.equal(approved.ok, true, JSON.stringify(approved));
    await f.call("start", { task_id: "F" });
    const original = (await f.call("list")).feature;
    const oldInstance = original.workflow.instance_id;
    assert.equal(await featureAuthorized({ featureId: "F" }, context, options), true);

    // An interrupted/failed attempt leaves external evidence behind.
    const originalArgs = await f.args("F");
    const first = await f.run(originalArgs, "NEEDS_DESIGN");
    assert.equal(first.status, "NEEDS_DESIGN", JSON.stringify(first));
    const oldReceipt = await readEvidence(f.dir, first.evidence.reference);
    assert.equal(oldReceipt.featureInstanceId, oldInstance);
    const beforeGit = await snapshot(f.dir);

    // This is a human/operator CLI invocation, never a native Pi tool.
    execFileSync("scaffold", ["clean", "--feature", "F", "--yes"], { cwd: f.dir, encoding: "utf8" });
    assert.deepEqual(await snapshot(f.dir), beforeGit);
    // Cleaning closes the feature: nothing is deleted, but a closed feature is no longer searched.
    assert.equal((await readdir(path.join(f.dir, ".scaffold", "features"))).length, 1);
    await assert.rejects(readEvidence(f.dir, first.evidence.reference), /open features/);

    let invoked = 0;
    const noExecution = {
      ...options,
      issueWorkflowOnly: true,
      invokeConductor: async () => {
        invoked++;
        assert.fail("Cleaned feature must not start the execution pipeline");
      },
    };
    const blocked = await executeAndReview(originalArgs, context, noExecution);
    assert.equal(blocked.status, "BLOCKED");
    assert.equal(invoked, 0);
    const checkpoint = await checkpointVerifiedTask(
      { ...f.scope("F"), evidenceRef: first.evidence.reference, authorizationMode: "manual" },
      context, { ...f.options, authorize: async () => assert.fail("Must not request checkpoint approval") },
    );
    assert.equal(checkpoint.ok, false);
    const completion = await scaffoldTasks({
      operation: "complete", feature_id: "F", task_id: "F",
      payload: {
        feature_id: "F", task_id: "F", source: "delivery-pipeline", result: "PASSED",
        reference: first.evidence.reference, summary: "Stale previous attempt",
      },
    }, context, f.options.scaffoldOptions);
    assert.equal(completion.ok, false);

    // Same ticket, approved design and Git baseline, but a distinct new instance.
    const restored = await f.call("init", {
      payload: {
        id: "F", title: "Ticket", objective: "Preserve behavior",
        requirements: [{ id: "R1", text: "Behavior works" }], design_ref: original.design_ref,
        context: original.context, baseline: f.base, branch: "feature/issues",
      },
    });
    assert.notEqual(restored.feature.workflow.instance_id, oldInstance);
    assert.equal(restored.feature.design_ref, original.design_ref);
    assert.equal(await featureAuthorized({ featureId: "F" }, context, options), false);
    await f.approve("F");
    await f.call("design-finish");
    // The old instance's approval does not carry over: Scaffold refuses to start without a new one.
    const early = await scaffoldTasks(
      { operation: "start", feature_id: "F", task_id: "F" }, context, options,
    );
    assert.equal(early.ok, false);
    assert.match(early.stderr, /Approve the feature direction/);
    assert.equal((await executeAndReview(await f.args("F"), context, noExecution)).status, "BLOCKED");
    assert.equal(invoked, 0);
    const freshApproval = await approveFeatureDirection(
      { featureId: "F" }, context, { ...options, confirm: async () => true },
    );
    assert.equal(freshApproval.ok, true, JSON.stringify(freshApproval));
    assert.notEqual(freshApproval.reference, approved.reference);
    await f.call("start", { task_id: "F" });

    // Even after fresh approval, replaying the previous incarnation's receipt
    // cannot resume an old task, although the external evidence still exists.
    const replay = await executeAndReview(
      { previousAttempt: first.evidence.reference, input: originalArgs.input },
      context,
      { ...noExecution, invokeConductor: async () => assert.fail("Old receipt cannot execute") },
    );
    assert.equal(replay.status, "BLOCKED", JSON.stringify(replay));
    const fresh = await f.run(await f.args("F"), "NEEDS_DESIGN");
    assert.equal(fresh.status, "NEEDS_DESIGN", JSON.stringify(fresh));
    assert.equal(fresh.evidence.attempt, 1, "Old attempt history must not consume new budgets");
    assert.equal(
      (await readEvidence(f.dir, fresh.evidence.reference)).featureInstanceId,
      restored.feature.workflow.instance_id,
    );
  },
);

test(
  "one retained direction approval covers execution and survives contexts without new confirmations",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    const context = { directory: f.dir },
      options = { scaffoldOptions: f.options.scaffoldOptions };
    const a = await f.args("F");
    let invocations = 0,
      confirmations = 0;
    const runtime = {
      ...options,
      issueWorkflowOnly: true,
      invokeConductor: async () => {
        invocations++;
        return {
          code: 2,
          stdout: JSON.stringify({
            schema: "fixture.delivery-outcome/v1",
            status: "NEEDS_DESIGN",
            phase: "review",
          }),
        };
      },
    };
    assert.equal(
      (await executeAndReview(a, context, runtime)).status,
      "BLOCKED",
    );
    assert.equal(invocations, 0);
    const denied = await approveFeatureDirection({ featureId: "F" }, context, {
      ...options,
      confirm: async () => false,
    });
    assert.equal(denied.ok, false);
    assert.equal(
      await featureAuthorized({ featureId: "F" }, context, options),
      false,
    );
    const approved = await approveFeatureDirection(
      { featureId: "F" },
      context,
      {
        ...options,
        confirm: async () => {
          confirmations++;
          return true;
        },
      },
    );
    assert.equal(approved.ok, true, JSON.stringify(approved));
    await f.call("start", { task_id: "F" });
    assert.equal(
      (await executeAndReview(a, context, runtime)).status,
      "NEEDS_DESIGN",
    );
    assert.equal(invocations, 1);
    const fresh =
      await import("../../src/tools/scaffold/feature-authorization.mjs?fresh-session");
    assert.equal(
      await fresh.featureAuthorized(f.scope("F"), context, options),
      true,
    );
    const reused = await fresh.approveFeatureDirection(
      { featureId: "F" },
      context,
      {
        ...options,
        confirm: async () => {
          confirmations++;
          return true;
        },
      },
    );
    assert.equal(reused.recovered, true);
    assert.equal(confirmations, 1);
    for (const patch of [
      { featureId: "other" },
      { branch: "other" },
      { featureBaseRef: "a".repeat(40) },
      { designRef: "wrong" },
      { task: { ...f.binding("F"), featureId: "other" } },
      { task: f.binding("missing") },
    ]) {
      assert.equal(
        await fresh.featureAuthorized(
          { featureId: "F", ...patch },
          context,
          options,
        ),
        false,
      );
    }
    f.g(
      "symbolic-ref",
      "refs/remotes/origin/HEAD",
      "refs/remotes/origin/feature/issues",
    );
    assert.equal(
      await fresh.featureAuthorized({ featureId: "F" }, context, options),
      false,
    );
    f.g("symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    const { inspectFeatureValidation } =
      await import("../../src/tools/feature-validation/feature.mjs");
    const inspected = await inspectFeatureValidation({ featureId: "F" }, context, options);
    assert.equal(inspected.ok, true, JSON.stringify(inspected));
    assert.equal(inspected.results.length, 0); // approval is never validation evidence
  },
);

test(
  "cancellation, branch changes during confirmation and corrupted evidence never grant permission",
  integration,
  async (t) => {
    const f = await fixture(t),
      context = { directory: f.dir },
      options = { scaffoldOptions: f.options.scaffoldOptions };
    const cancelled = new AbortController();
    const refused = await approveFeatureDirection(
      { featureId: "F" },
      { ...context, abort: cancelled.signal },
      {
        ...options,
        confirm: async () => {
          cancelled.abort();
          return true;
        },
      },
    );
    assert.equal(refused.ok, false);
    assert.equal(
      await featureAuthorized({ featureId: "F" }, context, options),
      false,
    );
    const raced = await approveFeatureDirection({ featureId: "F" }, context, {
      ...options,
      confirm: async () => {
        f.g("switch", "-qc", "feature/other");
        return true;
      },
    });
    assert.equal(raced.ok, false);
    f.g("switch", "feature/issues");
    const granted = await approveFeatureDirection({ featureId: "F" }, context, {
      ...options,
      confirm: async () => true,
    });
    assert.equal(granted.ok, true, JSON.stringify(granted));
    assert.equal(await featureAuthorized({ featureId: "F" }, context, options), true);
    // Altering the recorded approval breaks the ledger's hash chain: no permission is granted.
    const features = path.join(f.dir, ".scaffold", "features");
    const [instance] = await readdir(features);
    const ledger = path.join(features, instance, "ledger.jsonl");
    const lines = (await readFile(ledger, "utf8")).split("\n");
    const at = lines.findIndex((line) => line.includes('"direction-approve"'));
    assert.ok(at >= 0);
    lines[at] = lines[at].replace('"direction-approve"', '"direction-approvX"');
    await writeFile(ledger, lines.join("\n"));
    assert.equal(
      await featureAuthorized({ featureId: "F" }, context, options),
      false,
    );
  },
);

test(
  "seven productive corrections retain one issue, all obligations and authenticated checkpoint history",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    let a = await f.args("F"),
      latest;
    for (let n = 1; n <= 7; n++) {
      const r = await f.run(
        a,
        "NEEDS_DESIGN",
        () => writeFile(path.join(f.dir, "source.txt"), "progress " + n),
        "Independent regression " + n,
      );
      assert.equal(r.status, "NEEDS_DESIGN", JSON.stringify(r));
      assert.equal(r.evidence.attempt, n);
      latest = r.evidence.reference;
      a = {
        previousAttempt: latest,
        input: '{"operations":[]}',
        contextUpdates:
          n === 3
            ? [
                {
                  kind: "add_obligation",
                  id: "import-status",
                  text: "Validate imported quote statuses",
                  reason: "New regression requirement",
                },
              ]
            : [],
      };
    }
    const checkpoint = await f.finish("F", {
      previousAttempt: latest,
      input: '{"operations":[]}',
    });
    const chain = await authenticateAttemptChain(
      f.dir,
      checkpoint.evidenceRef,
      f.binding("F"),
    );
    assert.equal(chain.records.length, 8);
    assert.equal(chain.record.attempt, 8);
    assert.ok(
      chain.record.args.deliveryContext.obligations.some(
        (o) => o.id === "import-status",
      ),
    );
    assert.equal(chain.records[0].args.baseRef, f.base);
  },
);

test(
  "repeated equivalent review failures pause without deleting source or creating another invocation",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    let a = await f.args("F"),
      latest;
    for (let n = 1; n <= 3; n++) {
      const r = await f.run(a, "NEEDS_DESIGN");
      assert.equal(r.evidence.attempt, n);
      latest = r.evidence.reference;
      a = { previousAttempt: latest, input: '{"operations":[]}' };
    }
    const paused = await f.run(a, "NEEDS_DESIGN");
    assert.equal(paused.reason, "DIAGNOSIS_REQUIRED", JSON.stringify(paused));
    assert.equal(paused.evidence, undefined);
    assert.equal(f.g("rev-parse", "HEAD"), f.base);
    assert.equal(
      (await authenticateAttemptChain(f.dir, latest, f.binding("F"))).record
        .attempt,
      3,
    );
  },
);

test(
  "deleted evidence cannot become fresh history even when the working tree is clean",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    const first = await f.run(await f.args("F"), "NEEDS_DESIGN");
    // Receipts are ledger artifacts; the ledger still records the attempt that cited them.
    const features = path.join(f.dir, ".scaffold", "features");
    const [instance] = await readdir(features);
    await rm(path.join(features, instance, "artifacts"), { recursive: true });
    const cold = await f.run(await f.args("F"));
    assert.equal(cold.status, "BLOCKED", JSON.stringify(cold));
    const continued = await f.run({
      previousAttempt: first.evidence.reference,
      input: '{"operations":[]}',
    });
    assert.equal(continued.status, "BLOCKED", JSON.stringify(continued));
    assert.equal((await f.call("list")).feature.tasks.F.attempts.length, 1);
  },
);

test(
  "material obligation amendments require explicit retained authority and independent replacement verification",
  integration,
  async (t) => {
    const { approveDeliveryAmendment } =
      await import("../../src/tools/execute-and-review/context-amendment.mjs");
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    const authority = await approveFeatureDirection(
      { featureId: "F" },
      { directory: f.dir },
      { ...f.options, confirm: async () => true },
    );
    assert.equal(authority.ok, true, JSON.stringify(authority));
    const first = await f.run(await f.args("F"), "NEEDS_DESIGN");
    const record = await readEvidence(f.dir, first.evidence.reference);
    // Canonical requirements belong to Scaffold and are never amended here; a task-local criterion can be.
    const requirementItem = record.args.deliveryContext.contractItems.find((i) => i.requirement);
    assert.equal(requirementItem.id, "requirement:" + requirementItem.requirement);
    const refused = await approveDeliveryAmendment(
      { previousAttempt: first.evidence.reference, ids: [requirementItem.id], replacement: "Weaker", reason: "Narrow it" },
      { directory: f.dir },
      { ...f.options, confirm: async () => assert.fail("A requirement amendment must not reach approval") },
    );
    assert.match(refused.message, /Canonical feature requirements cannot be amended here: requirement:/);
    const id = record.args.deliveryContext.contractItems.find((i) => i.id.startsWith("issue_criterion_")).id;
    const request = {
      previousAttempt: first.evidence.reference,
      ids: [id],
      replacement: "Behavior works and imported statuses are validated",
      reason: "User changed the acceptance contract",
    };
    const denied = await approveDeliveryAmendment(
      request,
      { directory: f.dir },
      { ...f.options, confirm: async () => false },
    );
    assert.equal(denied.ok, false);
    assert.match(denied.message, /requires user approval/);
    const granted = await approveDeliveryAmendment(
      request,
      { directory: f.dir },
      { ...f.options, confirm: async () => true },
    );
    assert.equal(granted.ok, true, JSON.stringify(granted));
    const result = await f.run({
      previousAttempt: first.evidence.reference,
      input: '{"operations":[]}',
      contextUpdates: [
        {
          kind: "apply_amendment",
          reference: granted.reference,
          reason: request.reason,
        },
      ],
    });
    assert.equal(result.status, "PASSED", JSON.stringify(result));
    const next = await readEvidence(f.dir, result.evidence.reference);
    assert.ok(next.args.deliveryContext.original.includes("Behavior works"));
    assert.equal(
      next.args.deliveryContext.amendments[0].reference,
      granted.reference,
    );
    assert.ok(
      next.args.deliveryContext.obligations.some(
        (o) => o.source === granted.reference,
      ),
    );
    assert.equal(next.attempt, 2);
  },
);

test(
  "a user can override a recorded obligation before the issue's first attempt",
  integration,
  async (t) => {
    const { approveDeliveryAmendment } =
      await import("../../src/tools/execute-and-review/context-amendment.mjs");
    const { deliveryContractItems } =
      await import("../../src/lib/delivery-state/delivery-context.mjs");
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    const authority = await approveFeatureDirection(
      { featureId: "F" },
      { directory: f.dir },
      { ...f.options, confirm: async () => true },
    );
    assert.equal(authority.ok, true, JSON.stringify(authority));
    const args = await f.args("F");
    const feature = (await f.call("list")).feature;
    // Task-local criteria do not depend on the requirement scope.
    const items = deliveryContractItems(feature, feature.tasks.F, args.task, []);
    const criterion = items.find((i) => i.id.startsWith("issue_criterion_"));
    const request = {
      task: args.task,
      ids: [criterion.id],
      replacement: "Behavior works; the ticket's own dependency evidence is sufficient",
      reason: "The recorded gate was added by the agent and is not in the ticket",
    };
    // No attempt exists, so there is no receipt to name; the identity of the issue is used instead.
    const both = await approveDeliveryAmendment(
      { ...request, previousAttempt: "sha256:" + "0".repeat(64) },
      { directory: f.dir },
      { ...f.options, confirm: async () => true },
    );
    assert.match(both.message, /exactly one of previousAttempt/);
    const unknown = await approveDeliveryAmendment(
      { ...request, ids: ["no-such-obligation"] },
      { directory: f.dir },
      { ...f.options, confirm: async () => true },
    );
    assert.match(unknown.message, /Unknown original.*available: /);
    const shown = [];
    const denied = await approveDeliveryAmendment(
      request,
      { directory: f.dir },
      { ...f.options, confirm: async () => false },
    );
    assert.match(denied.message, /requires user approval/);
    const granted = await approveDeliveryAmendment(
      request,
      { directory: f.dir },
      { ...f.options, confirm: async (scope) => (shown.push(scope), true) },
    );
    assert.equal(granted.ok, true, JSON.stringify(granted));
    assert.equal(shown[0].previousAttempt, null);
    assert.deepEqual(shown[0].original.map((o) => o.id), [criterion.id]);
    const result = await f.run({
      ...args,
      contextUpdates: [{ kind: "apply_amendment", reference: granted.reference, reason: request.reason }],
    });
    assert.equal(result.status, "PASSED", JSON.stringify(result));
    const record = await readEvidence(f.dir, result.evidence.reference);
    assert.equal(record.args.deliveryContext.amendments[0].reference, granted.reference);
    assert.ok(record.args.deliveryContext.obligations.some((o) => o.source === granted.reference));
    // The original stays retained; only the user's explicit delta supersedes it.
    assert.ok(record.args.deliveryContext.contractItems.some((o) => o.id === criterion.id));
    // Once an attempt exists, the pre-execution form is no longer available.
    const late = await approveDeliveryAmendment(
      { ...request, ids: [items[2]?.id ?? items[0].id] },
      { directory: f.dir },
      { ...f.options, confirm: async () => true },
    );
    assert.equal(late.ok, false);
  },
);

test(
  "obsolete fixed-context continuations are rejected without changing long retained chains",
  integration,
  async (t) => {
    const { retainEvidence } =
      await import("../../src/lib/evidence/store.mjs");
    for (const count of [5, 70]) {
      const f = await fixture(t);
      await f.approve("F");
      await f.call("design-finish");
      await f.call("start", { task_id: "F" });
      const args = await f.args("F"),
        state = await snapshot(f.dir);
      let previous, originalBytes;
      for (let n = 1; n <= count; n++)
        previous = await retainEvidence(f.dir, {
          repository: f.dir,
          task: f.binding("F"),
          attempt: n,
          args: { ...args, ...(previous ? { previousAttempt: previous } : {}) },
          before: state,
          after: state,
          result: {
            status: "BLOCKED",
            stage: "REVIEW",
            reason: "LEGACY_REVIEW_UNAVAILABLE",
          },
        });
      const features = path.join(f.dir, ".scaffold", "features");
      const [instance] = await readdir(features);
      const original = path.join(features, instance, "artifacts", previous.split(":").at(-1));
      originalBytes = await readFile(original);
      const delivered = await f.run({
        previousAttempt: previous,
        input: '{"operations":[]}',
      });
      assert.equal(delivered.status, "BLOCKED", JSON.stringify(delivered));
      assert.match(delivered.message, /UNSUPPORTED_DELIVERY_FORMAT/);
      assert.equal(delivered.evidence, undefined);
      assert.deepEqual(await readFile(original), originalBytes);
      const chain = await authenticateAttemptChain(f.dir, previous, f.binding("F"));
      assert.equal(chain.records.length, count);
      assert.equal((await f.call("list")).feature.tasks.F.delivery, undefined);
    }
  },
);

test(
  "continuation prose is rejected; structured obligations retain inherited criteria",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    const first = await f.run(await f.args("F"), "NEEDS_DESIGN");
    const addition =
      "Clarification: imported invalid quote statuses need a dedicated regression";
    const rejected = await f.run({
      previousAttempt: first.evidence.reference,
      input: '{"operations":[]}',
      requirements: addition,
    });
    assert.equal(rejected.status, "BLOCKED");
    assert.match(rejected.message, /contextUpdates.add_obligation/);
    assert.equal(rejected.evidence, undefined);
    const next = await f.run({
      previousAttempt: first.evidence.reference,
      input: '{"operations":[]}',
      contextUpdates: [{ kind: "add_obligation", text: addition, reason: "Clarify retained regression coverage" }],
    });
    assert.equal(next.status, "PASSED", JSON.stringify(next));
    const record = await readEvidence(f.dir, next.evidence.reference);
    assert.ok(record.args.deliveryContext.original.includes("Behavior works"));
    assert.ok(
      record.args.deliveryContext.obligations.some((o) => o.text === addition),
    );
    assert.equal(record.attempt, 2);
  },
);

test(
  "named test-runner checks survive multiple continuations without implicit validator changes",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    const originalArgs = await f.args("F");
    const args = {
        ...originalArgs,
        checks: originalArgs.checks.map((check) =>
          check.name === "test"
            ? { ...check, command: ["pytest", "-q"], successCondition: ["fixture-test-evaluator"] }
            : check,
        ),
        // A bare pytest run is a whole-suite check, so a first attempt must say why.
        broadCheckJustifications: [
          { check: "test", reason: "Fixture runner cannot select individual tests" },
        ],
      };
    const previous = await f.run(args, "NEEDS_DESIGN");
    assert.equal(previous.status, "NEEDS_DESIGN", JSON.stringify(previous));
    const migrated = await f.run(
      { previousAttempt: previous.evidence.reference, input: '{"operations":[]}' },
      "NEEDS_DESIGN",
    );
    assert.equal(migrated.status, "NEEDS_DESIGN", JSON.stringify(migrated));
    const continued = await f.run({
      previousAttempt: migrated.evidence.reference,
      input: '{"operations":[]}',
    });
    assert.equal(continued.status, "PASSED", JSON.stringify(continued));
    const record = await readEvidence(f.dir, continued.evidence.reference);
    assert.equal(
      JSON.stringify(record.args.checks[1].successCondition),
      JSON.stringify(["fixture-test-evaluator"]),
      "the retained explicit evaluator is unchanged",
    );
    assert.deepEqual(record.args.checks[1].command, ["pytest", "-q"]);
    assert.equal(record.attempt, 3);
  },
);

test(
  "an outside working-tree change is recorded by reconciliation and the chain continues from it",
  integration,
  async (t) => {
    const f = await fixture(t);
    await f.approve("F");
    await f.call("design-finish");
    await f.call("start", { task_id: "F" });
    const first = await f.run(await f.args("F"), "NEEDS_DESIGN", () =>
      writeFile(path.join(f.dir, "stray.txt"), "requested to be removed\n"),
    );
    assert.ok(first.evidence, JSON.stringify(first));
    const receipt = first.evidence.reference;
    // The user removes the file the review flagged: the tree no longer matches the receipt.
    await rm(path.join(f.dir, "stray.txt"));
    const refused = await f.run({ previousAttempt: receipt, input: '{"operations":[]}' });
    assert.equal(refused.status, "BLOCKED");
    assert.equal(refused.code ?? refused.reason, "CONTINUATION_RECEIPT_INAPPLICABLE", JSON.stringify(refused));
    const ctx = { directory: f.dir };
    const deps = { confirm: async () => true };
    const decl = { task: f.binding("F"), previousAttempt: receipt, reason: "user removed stray.txt" };
    const reconciled = await reconcileExternalChanges(decl, ctx, { ...f.options, deps });
    assert.equal(reconciled.reason, "EXTERNAL_CHANGES_RECONCILED", JSON.stringify(reconciled));
    assert.equal(reconciled.evidence.attempt, 2);
    assert.ok(reconciled.changes.paths.some((p) => p.endsWith("stray.txt")));
    const chain = await authenticateAttemptChain(f.dir, reconciled.evidence.reference, f.binding("F"));
    assert.equal(chain.records.length, 2);
    assert.notEqual(chain.record.result.status, "PASSED");
    // The next attempt continues from the reconciliation receipt on the changed tree.
    const next = await f.run({ previousAttempt: reconciled.evidence.reference, input: '{"operations":[]}' }, "NEEDS_DESIGN");
    assert.equal(next.evidence.attempt, 3, JSON.stringify(next));
    // Reconciling again with nothing changed is refused, and a stale receipt is too.
    assert.equal((await reconcileExternalChanges({ ...decl, previousAttempt: next.evidence.reference }, ctx, { ...f.options, deps })).reason, "NOTHING_TO_RECONCILE");
    assert.equal((await reconcileExternalChanges(decl, ctx, { ...f.options, deps })).reason, "CONTINUATION_RECEIPT_STALE");
  },
);
