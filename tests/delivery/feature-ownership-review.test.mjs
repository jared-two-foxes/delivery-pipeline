// SA-702 end to end: each issue's review is scoped to what the issue owns. A feature shaped like SA-698 (root,
// parent P, leaves domain, backend and api) is designed through the scaffold_tasks tool with feature_ownership
// links against real Scaffold, then delivered through execute_and_review with a fake Conductor whose review
// answers exactly the obligations of the review.request/v2 it receives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createScaffoldTools } from "../../src/tools/scaffold/tools.mjs";
import { approveFeatureDirection } from "../../src/tools/scaffold/feature-authorization.mjs";
import { executeAndReview } from "../../src/tools/execute-and-review/adapter.mjs";
import { checkpointVerifiedTask } from "../../src/tools/checkpoint/scaffold.mjs";
import { designReference } from "../../src/lib/scaffold/contracts.mjs";
import { snapshot } from "../../src/lib/git/snapshot.mjs";
import { constraintItemId, objectiveItemId } from "../../src/lib/verification/feature-ownership.mjs";
import { findingObligations } from "../../src/lib/verification/obligations.mjs";
import { authenticateTaskEvidence } from "../../src/lib/verification/task-evidence.mjs";
import { ROLE_INSTRUCTION } from "../../src/lib/delivery-state/delivery-context.mjs";
import { domainResponse } from "../helpers/conductor-v2.mjs";
import { requirementsFor } from "../helpers/issue-plan.mjs";
import { recordTaskRequirementEvidence } from "../helpers/requirement-evidence.mjs";
import { integration } from "../helpers/feature-fixture.mjs";

const Type = new Proxy({}, { get: (_t, kind) => (...args) => ({ kind, args }) });
const [tool] = createScaffoldTools(Type);
const objective = "GET handlers return PeriodView";
const constraints = ["Extensions load in one batched query", "The SQL filter agrees with the Rust rule"];
const O = objectiveItemId(objective);
const [BATCHED, SQL] = constraints.map(constraintItemId);
const FEATURE = ["SA-1", O, BATCHED, SQL];

async function workspace(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "pi-ownership-review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  await writeFile(path.join(dir, ".gitignore"), ".scaffold/\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("switch", "-qc", "feature/own");
  const baseline = git("rev-parse", "HEAD");
  const designRef = designReference("Ticket SA-1");
  const call = async (params) => {
    const result = await tool.execute({ feature_id: "SA-1", ...params }, { cwd: dir });
    return { error: result.isError, data: result.details };
  };
  const ok = async (params) => {
    const r = await call(params);
    assert.equal(r.error, false, JSON.stringify(r.data));
    return r.data.data ?? r.data;
  };
  await ok({ operation: "init", payload: { id: "SA-1", title: "Period view", objective, context: "Ticket SA-1",
    design_ref: designRef, baseline, branch: "feature/own", constraints,
    requirements: ["domain", "backend", "api"].map((id) => ({ id: "SA-1." + id, text: "The " + id + " layer works" })) } });
  const approved = await approveFeatureDirection({ featureId: "SA-1" }, { directory: dir }, { confirm: async () => true });
  assert.equal(approved.ok, true, JSON.stringify(approved));
  return { dir, git, baseline, designRef, call, ok };
}

const issue = (id, extra) => ({ id, title: id, objective: "Deliver " + id, acceptance_criteria: [id + " works"],
  constraints: [], ...extra });
const own = (id, ...roles) => ({ id, roles });
// P owns the integrated objective and both constraints; backend delivers both constraints and verifies the
// batched one; api verifies the objective and the SQL constraint; domain owns no feature item (SA-698.domain).
const leaves = (sqlVerifier = "api") => [
  issue("domain", { requirements: [{ id: "SA-1.domain", roles: ["contribute", "verify"] }] }),
  issue("backend", { requirements: [{ id: "SA-1.backend", roles: ["contribute", "verify"] }],
    feature_ownership: [own(BATCHED, "contribute", "verify"), own(SQL, "contribute", ...(sqlVerifier === "backend" ? ["verify"] : []))] }),
  issue("api", { dependencies: ["backend"], requirements: [{ id: "SA-1.api", roles: ["contribute", "verify"] }],
    feature_ownership: [own(O, "verify"), ...(sqlVerifier === "api" ? [own(SQL, "verify")] : [])] }),
];

async function design(w, children = leaves(), sqlRoles = ["contribute", "verify"]) {
  await w.ok({ operation: "decompose", task_id: "SA-1", payload: [issue("P", {
    requirements: ["domain", "backend", "api"].map((id) => ({ id: "SA-1." + id, roles: ["verify"] })),
    feature_ownership: [own(O, "verify"), own(BATCHED, "contribute", "verify"), own(SQL, ...sqlRoles)] })] });
  return w.call({ operation: "decompose", task_id: "P", payload: children });
}

async function plan(w) {
  await design(w);
  for (;;) {
    const selected = await w.ok({ operation: "design-select" });
    const task = selected.context?.issue;
    if (!task) break;
    await w.ok({ operation: "design-record", task_id: task.id, payload: { summary: "Design " + task.id,
      verification: "Focused checks", approval: "Agent-designed",
      disposition: ["SA-1", "P"].includes(task.id) ? "decomposed" : "leaf" } });
  }
  await w.ok({ operation: "design-finish" });
}

const underlying = (command) => command.args[0].endsWith("input-guard.mjs") ? JSON.parse(command.args[1]) : command;
const verified = (id) => ({ obligation_id: id, disposition: "verified", evidence: "Inspected the change for " + id });

/**
 * One execute_and_review attempt. The fake review reads the review.request/v2 it was given and, by default,
 * verifies every obligation in it; `answer` may rewrite the assessments and `review` adds findings or a status.
 */
async function attempt(w, taskId, { answer = (a) => a, review = {}, previousAttempt } = {}) {
  let request;
  const feature = (await w.ok({ operation: "list" })).feature;
  const args = previousAttempt ? { previousAttempt, input: '{"operations":[]}' } : {
    task: { featureId: "SA-1", taskId, designRef: w.designRef },
    baseRef: w.git("rev-parse", "HEAD"),
    input: '{"operations":[]}',
    requirements: requirementsFor(feature.tasks[taskId], ""),
    checks: [{ name: "test", command: [process.execPath, "-e", "console.log('1 test passed')"] }],
  };
  const result = await executeAndReview(args, { directory: w.dir }, { invokeConductor: async (json) => {
    const raw = JSON.parse(json);
    const reviewCommand = underlying(raw.commands.at(-1));
    request = JSON.parse(await readFile(reviewCommand.args[reviewCommand.args.indexOf("--request") + 1], "utf8"));
    await writeFile(path.join(w.dir, taskId + ".txt"), taskId + "\n");
    const boundary = JSON.parse(raw.commands[1].args[1]);
    await writeFile(boundary.output, JSON.stringify(await snapshot(w.dir)));
    const status = review.status ?? "APPROVED";
    const outcome = { PASSED: "PASSED", CHANGES_REQUESTED: "NEEDS_DESIGN" }[status === "APPROVED" ? "PASSED" : status];
    return domainResponse(raw, { code: { PASSED: 0, NEEDS_DESIGN: 2 }[outcome], stderr: "", stdout: JSON.stringify({
      schema: "fixture.delivery-outcome/v1", status: outcome, phase: "review",
      checks: [{ name: "test", exit_code: 0, stdout: "1 test passed" }],
      review: { findings: [], ...review, status, obligation_assessments: answer(request.obligations.map((o) => verified(o.id))) },
    }) });
  } });
  return { result, request, obligations: request?.obligations.map((o) => o.id) };
}

async function checkpoint(w, taskId, result) {
  await recordTaskRequirementEvidence(w.dir, "SA-1", taskId, result.evidence.reference);
  await w.ok({ operation: "complete", task_id: taskId, payload: { feature_id: "SA-1", task_id: taskId, result: "PASSED",
    source: "delivery-pipeline", reference: result.evidence.reference, summary: "Verified " + taskId } });
  const done = await checkpointVerifiedTask({ task: { featureId: "SA-1", taskId, designRef: w.designRef },
    evidenceRef: result.evidence.reference, featureBaseRef: w.baseline, branch: "feature/own", defaultBranch: "main",
    protectedBranches: [], authorizationMode: "manual" }, { directory: w.dir }, { authorize: async () => true });
  assert.equal(done.ok, true, JSON.stringify(done));
  return done;
}

async function deliver(w, taskId, options) {
  await w.ok({ operation: "start", task_id: taskId });
  const run = await attempt(w, taskId, options);
  assert.equal(run.result.status, "PASSED", JSON.stringify(run.result));
  await checkpoint(w, taskId, run.result);
  return run;
}

const record = (w, taskId, run) =>
  authenticateTaskEvidence(w.dir, run.result.evidence.reference, { featureId: "SA-1", taskId, designRef: w.designRef });

test("SA-702: each issue in an SA-698-shaped feature is reviewed for exactly what it owns", integration, async (t) => {
  const w = await workspace(t);
  await plan(w);

  // SA-698.domain: the first attempt, with no contextUpdates, passes and checkpoints. Its request asks for its own
  // requirement only; the feature objective and constraints are context, each with a role and named owners.
  const domain = await deliver(w, "domain");
  assert.deepEqual(domain.obligations, ["requirement:SA-1.domain"]);
  assert.ok(domain.request.context.includes(ROLE_INSTRUCTION));
  const items = (await record(w, "domain", domain)).args.deliveryContext.contractItems;
  assert.deepEqual(items.filter((i) => FEATURE.slice(1).includes(i.id)).map((i) => [i.id, i.role]),
    [[O, "deferred"], [BATCHED, "inherited"], [SQL, "inherited"]]);
  for (const item of items) {
    assert.ok(["owned", "inherited", "deferred"].includes(item.role), JSON.stringify(item));
    if (item.role !== "owned") assert.ok(item.owners.length, JSON.stringify(item));
  }
  assert.deepEqual(items.find((i) => i.id === BATCHED).owners, ["P", "backend"]);

  // SA-698.backend: a non-blocking note about work api owns is informational: no obligation, and it passes.
  const note = { blocking: false, severity: "low", message: "The api routes for PeriodView are not wired yet" };
  const backend = await deliver(w, "backend", { review: { findings: [note] } });
  assert.deepEqual(backend.obligations, ["requirement:SA-1.backend", BATCHED, SQL]);
  const backendRecord = await record(w, "backend", backend);
  assert.deepEqual(findingObligations([backendRecord]), []);
  assert.deepEqual(backendRecord.args.deliveryContext.obligations, []);

  // The verifying issue is asked for the objective and the constraint it verifies; leaving one unverified blocks
  // and names it. The next attempt, which verifies it, passes.
  await w.ok({ operation: "start", task_id: "api" });
  const unverified = await attempt(w, "api", { answer: (a) => a.filter((x) => x.obligation_id !== SQL) });
  assert.deepEqual(unverified.obligations, ["requirement:SA-1.api", O, SQL]);
  assert.notEqual(unverified.result.status, "PASSED");
  assert.match(JSON.stringify(unverified.result), new RegExp(SQL + " \\[not assessed\\]"));
  const api = await attempt(w, "api", { previousAttempt: unverified.result.evidence.reference });
  assert.equal(api.result.status, "PASSED", JSON.stringify(api.result));
  await checkpoint(w, "api", api.result);

  // The parent and the root assess the integrated objective and every constraint.
  const parent = await deliver(w, "P");
  assert.deepEqual(parent.obligations, ["requirement:SA-1.api", "requirement:SA-1.backend", "requirement:SA-1.domain", O, BATCHED, SQL]);
  const root = await deliver(w, "SA-1");
  assert.deepEqual(root.obligations, [O, BATCHED, SQL]);
});

test("SA-702: a leaf change that breaks an inherited constraint still blocks, as an ordinary finding", integration, async (t) => {
  const w = await workspace(t);
  await plan(w);
  await w.ok({ operation: "start", task_id: "domain" });
  const breach = { blocking: true, severity: "high", path: "domain.txt",
    message: "Breaks inherited constraint " + BATCHED + ": loads each extension in its own query" };
  const first = await attempt(w, "domain", { review: { status: "CHANGES_REQUESTED", findings: [breach] } });
  assert.deepEqual(first.obligations, ["requirement:SA-1.domain"], "the inherited constraint is not an obligation");
  assert.equal(first.result.status, "NEEDS_DESIGN", JSON.stringify(first.result));
  // The finding is an open obligation the next review must assess.
  const next = await attempt(w, "domain", { previousAttempt: first.result.evidence.reference });
  const finding = next.request.obligations.find((o) => o.id.startsWith("finding-"));
  assert.ok(finding, JSON.stringify(next.request.obligations));
  assert.match(finding.question, /Breaks inherited constraint/);
  assert.equal(next.result.status, "PASSED", JSON.stringify(next.result));
});

test("SA-702: design-finish is refused through the tool while a feature constraint has no verifier", integration, async (t) => {
  const w = await workspace(t);
  // Nobody verifies the SQL constraint: neither api nor the parent, which only rolls up its delivery.
  const decomposed = await design(w, leaves("none"), ["contribute"]);
  assert.equal(decomposed.error, false, JSON.stringify(decomposed.data));
  assert.deepEqual(decomposed.data.data.feature_ownership.unmapped.map((u) => [u.id, u.missing]), [[SQL, ["verify"]]]);
  const refused = await w.call({ operation: "design-finish" });
  assert.equal(refused.error, true);
  assert.match(JSON.stringify(refused.data), new RegExp("Feature constraint coverage incomplete: " + SQL));
  assert.equal((await w.ok({ operation: "summary" })).summary.phase, "design");
});
