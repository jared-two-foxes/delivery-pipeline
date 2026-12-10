import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { executeAndReview } from "../helpers/conductor-v2.mjs";
import { inspectEvidence } from "../../src/tools/execute-and-review/inspect-evidence.mjs";
import { readEvidence, retainEvidence } from "../../src/lib/evidence/store.mjs";
import { authenticateTaskEvidence } from "../../src/tools/checkpoint/commit.mjs";
import { verificationChecks } from "../../src/lib/verification/checks.mjs";
import { ledgerFeature } from "../helpers/ledger-feature.mjs";

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "pi-selected-verification-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  // Scaffold state and run scratch space (.scaffold/) are always ignored in real repositories.
  git("config", "core.excludesfile", "");
  await appendFile(path.join(git("rev-parse", "--absolute-git-dir"), "info", "exclude"), ".scaffold/\n");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  await writeFile(path.join(dir, "source.txt"), "before");
  git("add", ".");
  git("commit", "-qm", "baseline");
  const ledger = await ledgerFeature(dir);
  const args = {
    input: '{"operations":[]}',
    baseRef: git("rev-parse", "HEAD"),
    requirements: await ledger.requirements("T", "Scoped change"),
    task: ledger.binding("T"),
    checks: [
      {
        name: "compile",
        command: [process.execPath, "-e", 'console.log("compiled")'],
      },
      {
        name: "invoice tests",
        command: [
          process.execPath,
          "-e",
          'console.log("3 invoice tests passed")',
        ],
      },
      {
        name: "client tests",
        command: [
          process.execPath,
          "-e",
          'console.log("2 client tests passed")',
        ],
      },
    ],
  };
  return { dir, args };
}

// Run the real argv commands and final snapshot wrapper, substituting only the
// unavailable Rust executor/reviewer. No live model or project test suite needed.
async function respond(json, patch = {}) {
  const request = JSON.parse(json);
  const checks = [];
  for (const check of request.checks) {
    let exit_code = 0,
      stdout = "",
      stderr = "";
    try {
      stdout = execFileSync(check.program, check.args, {
        cwd: request.repository_path,
        encoding: "utf8",
      });
    } catch (error) {
      exit_code = error.status;
      stdout = error.stdout;
      stderr = error.stderr;
    }
    checks.push({
      name: check.name,
      program: check.program,
      exit_code,
      stdout,
      stderr,
    });
    if (exit_code !== 0)
      return {
        code: 2,
        stdout: JSON.stringify({
          schema: "fixture.delivery-outcome/v1",
          status: "NEEDS_DESIGN",
          phase: "verification",
          execution: { success: true },
          checks,
          review: null,
        }),
        stderr: "",
      };
  }
  return {
    code: 0,
    stderr: "",
    stdout: JSON.stringify({
      schema: "fixture.delivery-outcome/v1",
      status: "PASSED",
      phase: "review",
      execution: { success: true },
      checks,
      review: { status: "APPROVED" },
      ...patch,
    }),
  };
}

test("forwards named commands in order without build/test defaults or shell interpretation", async (t) => {
  const f = await fixture(t);
  f.args.checks = [
    {
      name: "filtered Rust tests",
      command: ["cargo", "test", "--lib", "invoices::", "--", "--exact"],
    },
    {
      name: "literal arguments",
      command: ["tool", "a b", "$(do-not-execute)", ";"],
    },
  ];
  let calls = 0;
  const result = await executeAndReview(
    f.args,
    { directory: f.dir },
    {
      invokeConductor: async (json) => {
        calls++;
        // The delivery pipeline may add a success condition to recognised test runners; the command is unchanged.
        assert.deepEqual(
          JSON.parse(json).checks.map(({ name, program, args }, i, all) => {
            // The final check runs inside the source/index boundary wrapper; unwrap it to compare the command.
            if (i < all.length - 1) return { name, program, args };
            const { command } = JSON.parse(args[1]);
            return { name, program: command[0], args: command.slice(1) };
          }),
          f.args.checks.map((c) => ({
            name: c.name,
            program: c.command[0],
            args: c.command.slice(1),
          })),
        );
        return {
          code: 2,
          stdout: JSON.stringify({
            schema: "fixture.delivery-outcome/v1",
            status: "NEEDS_DESIGN",
            phase: "verification",
          }),
        };
      },
    },
  );
  assert.equal(result.status, "NEEDS_DESIGN", JSON.stringify(result));
  assert.equal(calls, 1);
});

test("invalid, empty, duplicate and ambiguous plans block before invocation or receipt creation", async (t) => {
  const f = await fixture(t);
  for (const checks of [
    null,
    [],
    {},
    Array(65).fill(f.args.checks[0]),
    [{ name: " ", command: ["true"] }],
    [
      { name: "duplicate", command: ["true"] },
      { name: "duplicate", command: ["true"] },
    ],
    [{ name: "test", command: [] }],
    [{ name: "test", command: [" "] }],
    [{ name: "test", command: ["tool", "\0"] }],
    [{ name: "test", command: ["tool"], timeoutMs: 1 }],
  ]) {
    const result = await executeAndReview(
      { ...f.args, checks },
      { directory: f.dir },
      {
        invokeConductor: () => assert.fail("invalid plan must not invoke"),
      },
    );
    assert.equal(result.status, "BLOCKED");
    assert.equal(result.evidence, undefined);
  }
});

test("task receipts authenticate every selected check and snapshot only after the last check", async (t) => {
  for (const single of [false, true]) {
    const f = await fixture(t);
    if (single) f.args.checks = f.args.checks.slice(-1);
    const result = await executeAndReview(
      f.args,
      { directory: f.dir },
      {
        invokeConductor: async (json) => {
          const request = JSON.parse(json);
          for (let i = 0; i < request.checks.length - 1; i++) {
            assert.deepEqual(request.checks[i], {
              name: f.args.checks[i].name,
              program: f.args.checks[i].command[0],
              args: f.args.checks[i].command.slice(1),
            });
          }
          const boundary = JSON.parse(request.checks.at(-1).args[1]);
          assert.deepEqual(boundary.command, f.args.checks.at(-1).command);
          return respond(json);
        },
      },
    );
    assert.equal(result.status, "PASSED", JSON.stringify(result));
    const evidence = await inspectEvidence(result.evidence.reference, {
      directory: f.dir,
    });
    assert.equal(evidence.structurallyVerified, true);
    assert.deepEqual(evidence.record.args.checks, f.args.checks);
    assert.equal(
      evidence.record.reviewSnapshot.digest,
      evidence.record.after.digest,
    );
    assert.equal(
      (
        await authenticateTaskEvidence(
          f.dir,
          result.evidence.reference,
          f.args.task,
        )
      ).attempt,
      1,
    );
    assert.match(result.conductor.checks.at(-1).stdout, /client tests passed/);
    for (const [caseIndex, checks] of [
      [],
      result.conductor.checks.slice(1),
      ...(single ? [] : [[...result.conductor.checks].reverse()]),
      [...result.conductor.checks, result.conductor.checks[0]],
      result.conductor.checks.map((c, i) =>
        i === 0 ? { ...c, exit_code: 1 } : c,
      ),
    ].entries()) {
      const forged = await retainEvidence(f.dir, {
        ...evidence.record,
        recordedAt: "invalid-result-" + caseIndex,
        result: { ...result, conductor: { ...result.conductor, checks } },
      });
      await assert.rejects(
        authenticateTaskEvidence(f.dir, forged, f.args.task),
      );
    }
  }
});

test("a receipt blocked only by the commit gate authenticates from its Conductor evidence", async (t) => {
  const f = await fixture(t);
  const result = await executeAndReview(f.args, { directory: f.dir }, { invokeConductor: respond });
  assert.equal(result.status, "PASSED", JSON.stringify(result));
  const { record } = await inspectEvidence(result.evidence.reference, { directory: f.dir });
  const gate = { ...result, status: "BLOCKED", stage: "EVIDENCE", reason: "COMMIT_GATE_FAILED", message: "commit refused" };
  const retain = (n, patch) => retainEvidence(f.dir, { ...record, recordedAt: "gate-" + n, ...patch });
  const ok = await retain(0, { result: gate });
  assert.equal((await authenticateTaskEvidence(f.dir, ok, f.args.task)).attempt, 1);
  const rejected = {
    "other blocked reason": { result: { ...gate, reason: "HEAD_CHANGED" } },
    "other blocked stage": { result: { ...gate, stage: "CHECKPOINT" } },
    "changes requested": { result: { ...gate, conductor: { ...gate.conductor, review: { ...gate.conductor.review, status: "CHANGES_REQUESTED" } } } },
    "no review snapshot": { result: gate, reviewSnapshot: null },
    "snapshot differs from reviewed tree": { result: gate, reviewSnapshot: { ...record.reviewSnapshot, digest: "0".repeat(64) } },
    "bookkeeping visible to review": { result: gate, reviewSnapshot: { ...record.reviewSnapshot, bookkeepingVisible: true } },
    "forged check result": { result: { ...gate, conductor: { ...gate.conductor, checks: gate.conductor.checks.slice(1) } } },
  };
  let n = 1;
  for (const [name, patch] of Object.entries(rejected))
    await assert.rejects(authenticateTaskEvidence(f.dir, await retain(n++, patch), f.args.task), undefined, name);
});

test("corrections retain the complete ordered plan and reject scope changes", async (t) => {
  const f = await fixture(t);
  const first = await executeAndReview(
    f.args,
    { directory: f.dir },
    {
      invokeConductor: async (json) => ({
        ...(await respond(json)),
        code: 2,
        stdout: JSON.stringify({
          schema: "fixture.delivery-outcome/v1",
          status: "NEEDS_DESIGN",
          phase: "review",
        }),
      }),
    },
  );
  assert.equal(first.status, "NEEDS_DESIGN");
  // A continuation inherits its requirements from the retained receipts and Scaffold.
  const { requirements: _inherited, ...continuation } = f.args;
  for (const checks of [
    f.args.checks.slice(1),
    [...f.args.checks].reverse(),
    f.args.checks.map((c, i) => (i ? c : { ...c, command: ["true"] })),
    f.args.checks.map((c, i) => (i ? c : { ...c, name: "renamed" })),
  ]) {
    const result = await executeAndReview(
      { ...continuation, checks, previousAttempt: first.evidence.reference },
      { directory: f.dir },
      {
        invokeConductor: () => assert.fail("changed plan must not invoke"),
      },
    );
    assert.equal(result.status, "BLOCKED");
    assert.match(result.message, /Verification plan mismatch/);
  }
  const corrected = await executeAndReview(
    { ...continuation, previousAttempt: first.evidence.reference },
    { directory: f.dir },
    { invokeConductor: respond },
  );
  assert.equal(corrected.status, "PASSED");
  assert.equal(corrected.evidence.attempt, 2);
  await authenticateTaskEvidence(
    f.dir,
    corrected.evidence.reference,
    f.args.task,
  );
});

test("failed checks stop later verification and cannot produce successful evidence", async (t) => {
  const f = await fixture(t);
  f.args.checks[1].command = [process.execPath, "-e", "process.exit(7)"];
  f.args.checks[2].command = [
    process.execPath,
    "-e",
    'require("fs").writeFileSync("must-not-run", "bad")',
  ];
  const result = await executeAndReview(
    f.args,
    { directory: f.dir },
    { invokeConductor: respond },
  );
  assert.equal(result.status, "NEEDS_DESIGN");
  assert.equal(result.conductor.checks.length, 2);
  assert.equal(result.conductor.checks[1].exit_code, 7);
  await assert.rejects(readFile(path.join(f.dir, "must-not-run")));
  assert.equal(
    (await inspectEvidence(result.evidence.reference, { directory: f.dir }))
      .structurallyVerified,
    false,
  );
});

test("source changes after the final selected check invalidate the review snapshot", async (t) => {
  const f = await fixture(t);
  const result = await executeAndReview(
    f.args,
    { directory: f.dir },
    {
      invokeConductor: async (json) => {
        const response = await respond(json);
        await writeFile(path.join(f.dir, "source.txt"), "drift during review");
        return response;
      },
    },
  );
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.reason, "REVIEW_SNAPSHOT_CHANGED");
  const receipt = await readEvidence(f.dir, result.evidence.reference);
  assert.notEqual(receipt.reviewSnapshot.digest, receipt.after.digest);
});

test("a receipt keeps the review's id normalisations when a snapshot or HEAD change blocks after review", async (t) => {
  for (const drift of ["source", "head"]) {
    const f = await fixture(t);
    const result = await executeAndReview(
      f.args,
      { directory: f.dir },
      {
        invokeConductor: async (json) => {
          // The reviewer answered the task's requirement under a bare (non-canonical) id.
          const response = await respond(json, { review: { status: "APPROVED", obligation_assessments: [
            { obligation_id: "F.works", disposition: "verified", evidence: "Inspected the change" }] } });
          await writeFile(path.join(f.dir, "source.txt"), "drift during review");
          if (drift === "head") {
            execFileSync("git", ["commit", "-qam", "moved during review"], { cwd: f.dir });
          }
          return response;
        },
      },
    );
    assert.equal(result.status, "BLOCKED", drift);
    assert.equal(result.reason, drift === "head" ? "HEAD_CHANGED" : "REVIEW_SNAPSHOT_CHANGED", drift);
    const receipt = await readEvidence(f.dir, result.evidence.reference);
    assert.deepEqual(receipt.requirementNormalisations,
      [{ requirement: "F.works", canonical: "requirement:F.works", assessed_as: "F.works" }], drift);
  }
});

test("verification accepts checks only, without legacy conversion", () => {
  const checks = [
    { name: "compile", command: ["cargo", "check"] },
    {
      name: "regressions",
      command: ["cargo", "test", "--test", "regression"],
      successCondition: ["validate-results"],
    },
  ];

  assert.deepEqual(verificationChecks({ checks }), checks);

  for (const args of [undefined, null, {}, { checks: [] }]) {
    assert.throws(() => verificationChecks(args));
  }
});
