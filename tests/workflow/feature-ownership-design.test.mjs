// SA-702: feature constraint ownership at design time, driven only through the scaffold_tasks tool against real
// Scaffold. Issues declare which feature objective/constraint items they own; design-finish is refused while a
// feature constraint has no owning leaf contributor and ordered verifier.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createScaffoldTools } from "../../src/tools/scaffold/tools.mjs";
import { approveFeatureDirection } from "../../src/tools/scaffold/feature-authorization.mjs";
import { ownershipCoverage } from "../../src/tools/scaffold/feature-ownership.mjs";
import { constraintItemId, objectiveItemId, ownershipGraph, parseOwnership, roleFor } from "../../src/lib/verification/feature-ownership.mjs";
import { integration } from "../helpers/feature-fixture.mjs";

const Type = new Proxy({}, { get: (_t, kind) => (...args) => ({ kind, args }) });
const [tool] = createScaffoldTools(Type);
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
const constraints = ["No change to the storage format", "Keep the public API stable"];
const [C0, C1] = constraints.map(constraintItemId);
const objective = "Record and display activity";
const O = objectiveItemId(objective);

async function workspace(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "pi-ownership-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "commit", "-q", "--allow-empty", "-m", "base");
  git(dir, "switch", "-qc", "feature/own");
  const baseline = git(dir, "rev-parse", "HEAD");
  const call = async (params) => {
    const result = await tool.execute({ feature_id: "SA-1", ...params }, { cwd: dir });
    return { error: result.isError, data: result.details };
  };
  const ok = async (params) => {
    const r = await call(params);
    assert.equal(r.error, false, JSON.stringify(r.data));
    return r.data;
  };
  const initialized = await ok({ operation: "init", payload: { id: "SA-1", title: "Activity", objective, context: "Ticket SA-1",
    design_ref: "sha256:context", baseline, branch: "feature/own", constraints,
    requirements: [{ id: "SA-1.AC1", text: "Activity is recorded" }] } });
  // The childless root owns everything, so nothing is unmapped yet, but the response already lists every feature
  // item id and text a first decompose needs.
  assert.deepEqual(initialized.data.feature_ownership.unmapped, []);
  assert.deepEqual(initialized.data.feature_ownership.items, [{ id: O, kind: "objective", text: objective },
    ...constraints.map((text, i) => ({ id: constraintItemId(text, i), kind: "constraint", text }))]);
  const approved = await approveFeatureDirection({ featureId: "SA-1" }, { directory: dir }, { confirm: async () => true });
  assert.equal(approved.ok, true, JSON.stringify(approved));
  return { dir, call, ok };
}
const child = (id, extra) => ({ id, title: id, objective: "Do " + id, acceptance_criteria: [id + " works"], constraints: [],
  requirements: [{ id: "SA-1.AC1", roles: ["contribute", "verify"] }], ...extra });
const record = (disposition) => ({ summary: "Design", verification: "Checks", approval: "Agent-designed", disposition });

test("design-finish refuses an unowned feature constraint and succeeds once every constraint is owned", integration, async (t) => {
  const w = await workspace(t);
  // C1 is owned; C0 has no issue at all. The compact response names the gap with each item's id and text.
  const added = await w.ok({ operation: "decompose", task_id: "SA-1", payload: [
    child("store", { feature_ownership: [{ id: C1, roles: ["contribute"] }, { id: O, roles: ["contribute"] }] }),
    child("check", { dependencies: ["store"], feature_ownership: [{ id: C1, roles: ["verify"] }] }),
  ] });
  assert.equal(added.data.feature_ownership.complete, false);
  assert.deepEqual(added.data.feature_ownership.unmapped, [{ id: C0, text: constraints[0], missing: ["contribute", "verify"] }]);

  await w.ok({ operation: "design-record", task_id: "SA-1", payload: record("decomposed") });
  for (const id of ["store", "check"]) await w.ok({ operation: "design-record", task_id: id, payload: record("leaf") });
  const refused = await w.call({ operation: "design-finish" });
  assert.equal(refused.error, true);
  assert.equal(refused.data.reason, "COMMAND_FAILED");
  assert.match(refused.data.message, /Feature constraint coverage incomplete/);
  assert.match(refused.data.message, new RegExp(C0));
  assert.deepEqual(refused.data.feature_ownership.unmapped.map((u) => u.id), [C0]);
  assert.equal((await w.ok({ operation: "summary" })).data.summary.phase, "design", "nothing was recorded");

  // Ownership is stored in the issue's own context and parsed back by delivery.
  const listed = (await w.ok({ operation: "list" })).data.feature;
  assert.deepEqual(parseOwnership(listed.tasks.store.context), [{ id: O, roles: ["contribute"] }, { id: C1, roles: ["contribute"] }].sort((a, b) => a.id < b.id ? -1 : 1));

  // A new owning leaf for C0, ordered before its verifier, completes coverage; design-finish then succeeds.
  const fixed = await w.ok({ operation: "add", payload: [
    child("format", { feature_ownership: [{ id: C0, roles: ["contribute", "verify"] }] })] });
  assert.equal(fixed.data.feature_ownership.complete, true, JSON.stringify(fixed.data.feature_ownership));
  await w.ok({ operation: "design-record", task_id: "format", payload: record("leaf") });
  assert.equal((await w.ok({ operation: "design-finish" })).data.phase, "implement");

  // Delivery sees the same mapping: store owns C1, check inherits C0 from format.
  const feature = (await w.ok({ operation: "list" })).data.feature;
  const graph = ownershipGraph(feature, Object.values(feature.tasks));
  assert.deepEqual(roleFor(graph, C1, "store"), { role: "owned" });
  assert.deepEqual(roleFor(graph, C0, "check"), { role: "inherited", owners: ["format"] });
  assert.equal(ownershipCoverage(feature).complete, true);
});

test("invalid or forged ownership is refused before Scaffold records anything", integration, async (t) => {
  const w = await workspace(t);
  const unknown = await w.call({ operation: "decompose", task_id: "SA-1", payload: [
    child("a", { feature_ownership: [{ id: "feature_constraint_9-0000000000000000", roles: ["contribute"] }] })] });
  assert.equal(unknown.error, true);
  assert.equal(unknown.data.reason, "INVALID_ARGUMENTS");
  assert.match(unknown.data.message, /FEATURE_OWNERSHIP_INVALID/);

  const badRole = await w.call({ operation: "decompose", task_id: "SA-1", payload: [
    child("a", { feature_ownership: [{ id: C0, roles: ["own"] }] })] });
  assert.equal(badRole.error, true);
  assert.equal(badRole.data.reason, "INVALID_ARGUMENTS");

  const forged = await w.call({ operation: "decompose", task_id: "SA-1", payload: [
    child("a", { context: "pi.feature-ownership/v1 {\"links\":[]}" })] });
  assert.equal(forged.error, true);
  assert.equal(forged.data.reason, "INVALID_ARGUMENTS");
  assert.match(forged.data.message, /written only by scaffold_tasks/);

  const list = (await w.ok({ operation: "list" })).data.feature;
  assert.deepEqual(Object.keys(list.tasks), ["SA-1"], "no task was added");
});

test("a child narrows its parent: it cannot claim an item a non-root parent does not claim", integration, async (t) => {
  const w = await workspace(t);
  // The root may be split without links of its own; "plain" claims nothing, "owner" claims C0.
  await w.ok({ operation: "decompose", task_id: "SA-1", payload: [
    child("plain"), child("owner", { feature_ownership: [{ id: C0, roles: ["contribute", "verify"] }] })] });
  const widened = await w.call({ operation: "decompose", task_id: "plain", payload: [
    child("plain.a", { feature_ownership: [{ id: C0, roles: ["contribute"] }] })] });
  assert.equal(widened.error, true);
  assert.equal(widened.data.reason, "INVALID_ARGUMENTS");
  assert.match(widened.data.message, /is not claimed by the parent issue/);
  const sideways = await w.call({ operation: "decompose", task_id: "owner", payload: [
    child("owner.a", { feature_ownership: [{ id: C1, roles: ["contribute"] }] })] });
  assert.equal(sideways.error, true);
  assert.match(sideways.data.message, new RegExp(C1 + " is not claimed by the parent issue"));
  assert.deepEqual(Object.keys((await w.ok({ operation: "list" })).data.feature.tasks).sort(), ["SA-1", "owner", "plain"]);
  // The workflow root itself may still be split without links of its own (test 1 claims items under SA-1 directly).
  // An extra top-level issue created by `add` is not the root: split without links, its children claim nothing.
  await w.ok({ operation: "add", payload: [child("extra")] });
  const topLevel = await w.call({ operation: "decompose", task_id: "extra", payload: [
    child("extra.a", { feature_ownership: [{ id: C1, roles: ["contribute"] }] })] });
  assert.equal(topLevel.error, true);
  assert.equal(topLevel.data.reason, "INVALID_ARGUMENTS");
  assert.match(topLevel.data.message, new RegExp(C1 + " is not claimed by the parent issue"));
  // Narrowing is accepted, and a child of an unlinked parent may still be added without links.
  await w.ok({ operation: "decompose", task_id: "owner", payload: [
    child("owner.a", { feature_ownership: [{ id: C0, roles: ["contribute"] }] })] });
  await w.ok({ operation: "decompose", task_id: "plain", payload: [child("plain.a")] });
});

test("a feature without constraints, or with a childless root, needs no ownership links", integration, async (t) => {
  const w = await workspace(t);
  // A childless root owns every item, as it owns every requirement.
  await w.ok({ operation: "design-record", task_id: "SA-1", payload: record("leaf") });
  assert.equal((await w.ok({ operation: "design-finish" })).data.phase, "implement");
});
