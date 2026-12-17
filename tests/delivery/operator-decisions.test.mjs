import test from "node:test";
import assert from "node:assert/strict";
import { retainedDecisions } from "../../src/lib/evidence/operator-decisions.mjs";

const ref = "a".repeat(32), line = `[decision:${ref}] Return only IDs`;
const binding = { ticket: "SA-733", branch: "ticket", baseline: "base" };
const feature = {
  id: binding.ticket, branch: binding.branch, base: binding.baseline, design_ref: "design",
  workflow: { phase: "implement" },
  tasks: { t: { id: "t", attempts: [{ receipt: "receipt", status: "BLOCKED" }] } },
};
const record = {
  task: { featureId: feature.id, taskId: "t", designRef: "design" },
  result: { status: "BLOCKED" },
  args: { deliveryContext: { schema: "pi.delivery-context/v1", updates: [{ kind: "add_obligation", text: line }] } },
};
const check = (f, r) => retainedDecisions(".", f, binding, [ref], async () => r);

test("only retained, bound context acknowledges an answer even if checks failed", async () => {
  assert.deepEqual(await check(feature, record), [ref]);
  assert.deepEqual(await check({ ...feature, branch: "other" }, record), []);
  assert.deepEqual(await check(feature, { ...record, task: { ...record.task, designRef: "old" } }), []);
  assert.deepEqual(await check(feature, { ...record, args: { contextUpdates: [{text: line}] } }), []);
  await assert.rejects(retainedDecisions(".", feature, binding, [ref], async () => { throw Error("missing"); }));
});
test("design decisions require an implementation-ready feature and summary", async () => {
  const f = structuredClone(feature);
  f.tasks.t.attempts = [];
  f.tasks.t.designs = [{ summary: line }];
  assert.deepEqual(await check(f), [ref]);
  f.workflow.phase = "design";
  assert.deepEqual(await check(f), []);
  f.workflow.phase = "implement";
  f.tasks.t.designs.push({ summary: `[decision:${ref}]` });
  assert.deepEqual(await check(f), []);
});

test("initial additional scope survives and unrelated mentions cannot acknowledge", async () => {
  const r = structuredClone(record);
  const context = r.args.deliveryContext;
  context.updates = [];
  context.original = "quoted example: " + line;
  assert.deepEqual(await check(feature, r), []);
  context.original = "Scope\n" + line;
  assert.deepEqual(await check(feature, r), [ref]);
  r.result.stage = "STARTED";
  assert.deepEqual(await check(feature, r), []);
});
