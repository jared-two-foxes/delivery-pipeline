import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseRoutes, resolveRoutes, DEFAULT_ROUTES, routeModel, changeSize } from "../../src/lib/review/routing.mjs";
import { telemetryPath, numericUsage, recordReview } from "../../src/lib/review/telemetry.mjs";
import { reviewChanges } from "../../src/lib/review/adapter.mjs";

const routes = [
  { model: "mid/b", minLines: 100, minFiles: 5 },
  { model: "top/c", minLines: 1000, minRequirementsBytes: 50000 },
];

test("the last matching route wins and nothing matching leaves the default", () => {
  assert.equal(routeModel(routes, { files: 1, lines: 10, requirementsBytes: 100 }), undefined);
  assert.equal(routeModel(routes, { files: 6, lines: 10, requirementsBytes: 100 }), "mid/b");
  assert.equal(routeModel(routes, { files: 1, lines: 150, requirementsBytes: 100 }), "mid/b");
  assert.equal(routeModel(routes, { files: 1, lines: 10, requirementsBytes: 60000 }), "top/c");
  assert.equal(routeModel(routes, { files: 9, lines: 5000, requirementsBytes: 1 }), "top/c");
  assert.equal(routeModel([], { files: 99, lines: 99999, requirementsBytes: 1 }), undefined);
});

test("route configuration is validated", () => {
  assert.deepEqual(parseRoutes(undefined), []);
  assert.deepEqual(parseRoutes(" "), []);
  assert.equal(parseRoutes(JSON.stringify(routes)).length, 2);
  for (const bad of ["nope", "{}", "[{}]", '[{"model":"m"}]', '[{"model":"m","minLines":0}]',
    '[{"model":"m","minLines":1.5}]', '[{"model":"m","minLines":1,"extra":1}]', '[{"minLines":1}]'])
    assert.throws(() => parseRoutes(bad), e => e.reason === "INVALID_CONFIGURATION");
});

async function repo(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "routing-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
  git("init", "-q"); git("config", "user.name", "T"); git("config", "user.email", "t@example.invalid");
  await writeFile(path.join(dir, "a.txt"), "1\n2\n3\n"); git("add", "."); git("commit", "-qm", "base");
  return { dir, git, base: git("rev-parse", "HEAD") };
}

test("change size counts tracked changes and untracked files, for working and committed heads", async t => {
  const r = await repo(t);
  await writeFile(path.join(r.dir, "a.txt"), "1\nx\n3\ny\n"); await writeFile(path.join(r.dir, "new.txt"), "n");
  assert.deepEqual(await changeSize(r.dir, r.base, ":working", "abc"), { files: 2, lines: 3, requirementsBytes: 3 });
  r.git("add", "a.txt"); r.git("commit", "-qm", "c");
  assert.deepEqual(await changeSize(r.dir, r.base, r.git("rev-parse", "HEAD")), { files: 1, lines: 3, requirementsBytes: 0 });
  assert.equal((await changeSize("/nonexistent", "x", ":working")).files, 0);
});

test("telemetry keeps only numeric usage, is skipped under test unless pathed, and never throws", async t => {
  assert.deepEqual(numericUsage({ input_tokens: 5, model: "x", nested: { a: 1 }, n: NaN }), { input_tokens: 5 });
  assert.equal(numericUsage("x"), undefined);
  assert.equal(telemetryPath({ NODE_TEST_CONTEXT: "child" }), null);
  assert.equal(telemetryPath({ REVIEW_TELEMETRY: "off", REVIEW_TELEMETRY_PATH: "/x" }), null);
  const dir = await mkdtemp(path.join(tmpdir(), "telemetry-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "sub", "t.jsonl");
  await recordReview({ tool: "t", model: "m", status: "APPROVED" }, { REVIEW_TELEMETRY_PATH: file });
  const line = JSON.parse((await readFile(file, "utf8")).trim());
  assert.equal(line.schema, "pi.review-telemetry/v1"); assert.equal(line.model, "m");
  await recordReview({ x: 1 }, { REVIEW_TELEMETRY_PATH: path.join(file, "under-a-file", "t.jsonl") });
});

async function stubbed(t, variant) {
  const r = await repo(t);
  const log = path.join(r.dir, "..", path.basename(r.dir) + ".models");
  const stub = path.join(r.dir, "..", path.basename(r.dir) + ".cjs");
  await writeFile(stub, `
const fs = require('node:fs'); const a = process.argv.slice(2);
const model = a[a.indexOf('--model') + 1]; fs.appendFileSync(${JSON.stringify(log)}, model + '\\n');
const incomplete = ${JSON.stringify(variant)} === 'INCOMPLETE' && !model.startsWith('top/');
console.log(JSON.stringify({ schema: 'review.result/v1', status: incomplete ? 'INDETERMINATE' : 'APPROVED',
  reason: incomplete ? 'BUDGET_EXHAUSTED' : 'REVIEW_COMPLETED', review_id: 'x', completed_at: 'now', findings: [],
  usage: { turns: 7, input_tokens: 100 } }));
process.exit(incomplete ? 3 : 0);`);
  t.after(() => Promise.all([rm(log, { force: true }), rm(stub, { force: true })]));
  await writeFile(path.join(r.dir, "a.txt"), "1\n" + "x\n".repeat(150));
  return { ...r, log, options: { executable: process.execPath, prefixArgs: [stub] } };
}
const env = (t, vars) => { const old = {}; for (const [k, v] of Object.entries(vars)) { old[k] = process.env[k]; process.env[k] = v; }
  t.after(() => { for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : process.env[k] = v; }); };

test("review_changes starts on the routed model, honours an explicit model, and records telemetry", async t => {
  const r = await stubbed(t, "OK"); const file = path.join(r.dir, "..", path.basename(r.dir) + ".jsonl");
  t.after(() => rm(file, { force: true }));
  env(t, { REVIEW_MODEL_ROUTES: JSON.stringify(routes), REVIEW_TELEMETRY_PATH: file });
  const args = { repository: r.dir, baseRef: r.base, requirements: "Review it." };
  assert.equal((await reviewChanges(args, {}, r.options)).model, "mid/b");
  assert.equal((await reviewChanges({ ...args, model: "mine/x" }, {}, r.options)).model, "mine/x");
  const rows = (await readFile(file, "utf8")).trim().split("\n").map(l => JSON.parse(l));
  assert.equal(rows.length, 2); assert.equal(rows[0].routed, true); assert.equal(rows[1].routed, false);
  assert.deepEqual(rows[0].usage, { turns: 7, input_tokens: 100 }); assert.equal(rows[0].lines, 152);
  assert.equal(rows[0].files, 1);
});

test("a routed start continues the escalation chain after its own position", async t => {
  const r = await stubbed(t, "INCOMPLETE");
  env(t, { REVIEW_MODEL_ROUTES: JSON.stringify(routes), REVIEW_TELEMETRY: "off" });
  const result = await reviewChanges({ repository: r.dir, baseRef: r.base, requirements: "Review it.",
    escalationModels: ["low/a", "mid/b", "top/c"] }, {}, r.options);
  assert.equal(result.model, "top/c");
  assert.deepEqual((await readFile(r.log, "utf8")).trim().split("\n"), ["mid/b", "top/c"]);
});

test("invalid routes fail the review without escalating; setup failures are not escalated", async t => {
  const r = await stubbed(t, "OK");
  env(t, { REVIEW_MODEL_ROUTES: "nope", REVIEW_TELEMETRY: "off" });
  const bad = await reviewChanges({ repository: r.dir, baseRef: r.base, requirements: "x", escalationModels: ["a/b"] }, {}, r.options);
  assert.equal(bad.reason, "INVALID_CONFIGURATION"); assert.equal(bad.attempts.length, 1);
  delete process.env.REVIEW_MODEL_ROUTES;
  const ref = await reviewChanges({ repository: r.dir, baseRef: "no-such-ref", requirements: "x", escalationModels: ["a/b"] }, {}, r.options);
  assert.equal(ref.status, "ERROR"); assert.equal(ref.attempts.length, 1);
});

test("built-in routes apply when unset, and an empty array turns routing off", () => {
  assert.equal(resolveRoutes({}), DEFAULT_ROUTES);
  assert.deepEqual(resolveRoutes({ REVIEW_MODEL_ROUTES: "[]" }), []);
  assert.equal(parseRoutes(JSON.stringify(DEFAULT_ROUTES)).length, DEFAULT_ROUTES.length);
  assert.equal(routeModel(DEFAULT_ROUTES, { files: 2, lines: 50, requirementsBytes: 1000 }), undefined);
  assert.equal(routeModel(DEFAULT_ROUTES, { files: 1, lines: 450, requirementsBytes: 1000 }), "opencode/gpt-6.2-sol");
  assert.equal(routeModel(DEFAULT_ROUTES, { files: 1, lines: 10, requirementsBytes: 70000 }), "opencode/gpt-6.2-astra");
});
