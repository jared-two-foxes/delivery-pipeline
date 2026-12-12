import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OWNERSHIP_MARKER, featureItems, normalizeLinks, encodeOwnership, parseOwnership, validateLinks,
  ownershipGraph, roleFor,
} from "../../src/lib/verification/feature-ownership.mjs";
import { deliveryContractItems } from "../../src/lib/delivery-state/delivery-context.mjs";

const feature = { objective: "GET handlers return PeriodView", constraints: ["Batched extension query", "SQL filter agrees with Rust"] };
const [objective, batched, sql] = featureItems(feature).map((i) => i.id);
const block = (links) => "Context." + encodeOwnership(links);
const task = (id, parent, extra = {}) => ({ id, parent_id: parent, dependencies: [], context: "", ...extra });

// SA-698 shape: root R with parent P, whose leaves are domain, backend and api.
function sa698({ apiLinks = [{ id: sql, roles: ["verify"] }] } = {}) {
  return {
    R: task("R", null),
    P: task("P", "R", { context: block([{ id: batched, roles: ["contribute", "verify"] }, { id: sql, roles: ["contribute", "verify"] }]) }),
    domain: task("domain", "P"),
    backend: task("backend", "P", { context: block([{ id: batched, roles: ["contribute", "verify"] }, { id: sql, roles: ["contribute"] }]) }),
    api: task("api", "P", { dependencies: ["backend"], context: block(apiLinks) }),
  };
}

test("ids are the contract-item ids deliveryContractItems has always used", () => {
  const items = deliveryContractItems(feature, { acceptance_criteria: ["a"] }, { taskId: "T" }, []);
  assert.deepEqual(items.filter((i) => /^feature_/.test(i.id)).map((i) => i.id).sort(), [objective, batched, sql].sort());
  assert.match(objective, /^feature_objective-[0-9a-f]{16}$/);
  assert.match(sql, /^feature_constraint_1-[0-9a-f]{16}$/);
  assert.deepEqual(featureItems(feature).map((i) => i.kind), ["objective", "constraint", "constraint"]);
  assert.deepEqual(featureItems({ objective: "o" }).length, 1);
});

test("encoded links round-trip through a task context in canonical form", () => {
  const links = [{ id: sql, roles: ["verify", "contribute"] }, { id: batched, roles: ["verify"] }];
  const context = "Some design context" + encodeOwnership(links);
  assert.deepEqual(parseOwnership(context), normalizeLinks(links));
  assert.deepEqual(parseOwnership(context).map((l) => l.id), [batched, sql].sort());
  assert.deepEqual(parseOwnership(context).find((l) => l.id === sql).roles, ["contribute", "verify"]);
  assert.equal(parseOwnership(encodeOwnership(links).trimStart()).length, 2);
  assert.equal(parseOwnership("No block here"), null);
  assert.equal(parseOwnership(undefined), null);
});

test("malformed, misplaced or non-canonical blocks are refused with the problem named", () => {
  const good = encodeOwnership([{ id: sql, roles: ["verify"] }]);
  const cases = [
    ["x" + good + "\n", /last line/],
    ["x" + good + good, /last line/],
    [OWNERSHIP_MARKER + " mentioned\n" + good, /last line/],
    ["x\n\n" + OWNERSHIP_MARKER + " {not json", /not valid JSON/],
    ["x\n\n" + OWNERSHIP_MARKER + ' {"links":[],"extra":1}', /must be \{"links"/],
    ["x\n\n" + OWNERSHIP_MARKER + ' {"links":[]}', /nonempty array/],
    ["x\n\n" + OWNERSHIP_MARKER + ' {"links":[{"id":"a","roles":["own"]}]}', /roles must be/],
    ["x\n\n" + OWNERSHIP_MARKER + ' {"links":[{"id":"a","roles":["verify","verify"]}]}', /roles must be/],
    ["x\n\n" + OWNERSHIP_MARKER + ' {"links":[{"id":"a","roles":["verify"]},{"id":"a","roles":["verify"]}]}', /duplicate link: a/],
    ["x\n\n" + OWNERSHIP_MARKER + ' {"links":[{"id":"a","roles":["verify"],"x":1}]}', /exactly id and roles/],
    ["x\n\n" + OWNERSHIP_MARKER + ' {"links":[{"roles":["verify"],"id":"a"}]}', /canonical/],
  ];
  for (const [context, message] of cases)
    assert.throws(() => parseOwnership(context),
      (e) => /^FEATURE_OWNERSHIP_INVALID: /.test(e.message) && message.test(e.message), context);
});

test("validateLinks refuses unknown ids and children widening their parent's claim", () => {
  assert.deepEqual(validateLinks(feature, [{ id: sql, roles: ["verify"] }]), [{ id: sql, roles: ["verify"] }]);
  assert.throws(() => validateLinks(feature, [{ id: "feature_constraint_9-0000", roles: ["verify"] }]), /unknown feature item/);
  assert.throws(() => validateLinks(feature, [{ id: batched, roles: ["verify"] }], [{ id: sql, roles: ["verify"] }]),
    /not claimed by the parent/);
  assert.equal(validateLinks(feature, [{ id: sql, roles: ["verify"] }], [{ id: sql, roles: ["contribute"] }]).length, 1);
});

test("a fully mapped SA-698 graph has no problems and mirrors requirement coverage", () => {
  const graph = ownershipGraph(feature, sa698());
  assert.equal(graph.legacy, false);
  assert.deepEqual(graph.problems, []);
  const byId = Object.fromEntries(graph.items.map((i) => [i.id, i]));
  assert.deepEqual(byId[batched].contributors, ["backend"]);
  assert.deepEqual(byId[batched].verifiers, ["P", "backend"]);
  assert.deepEqual(byId[sql].contributors, ["backend"]);
  assert.deepEqual(byId[sql].verifiers, ["P", "api"]);
  assert.deepEqual(byId[objective].contributors, ["R"]);
  // Scaffold returns tasks as an object keyed by id; an array is accepted too.
  assert.deepEqual(ownershipGraph(feature, Object.values(sa698())).problems, []);
});

test("coverage problems name each constraint and what is missing", () => {
  const unowned = { R: task("R", null), a: task("a", "R", { context: block([{ id: batched, roles: ["contribute", "verify"] }]) }) };
  assert.deepEqual(ownershipGraph(feature, unowned).problems, [sql + " missing contributor", sql + " missing verifier"]);

  // api verifies sql but is not ordered after backend, its contributor; P no longer verifies.
  const unordered = sa698();
  unordered.api.dependencies = [];
  unordered.P.context = block([{ id: batched, roles: ["contribute", "verify"] }, { id: sql, roles: ["contribute"] }]);
  assert.deepEqual(ownershipGraph(feature, unordered).problems, [
    sql + " contributor backend has no verifier ordered after it",
    sql + " verifier api is not ordered after a contributor",
  ]);

  // A parent's verify link counts (its children are its prerequisites); a parent's contribute link does not.
  const parentVerifies = sa698({ apiLinks: [{ id: sql, roles: ["contribute"] }] });
  parentVerifies.backend.context = block([{ id: batched, roles: ["contribute", "verify"] }]);
  assert.deepEqual(ownershipGraph(feature, parentVerifies).problems, []);
  parentVerifies.P.context = block([{ id: batched, roles: ["contribute", "verify"] }, { id: sql, roles: ["contribute"] }]);
  assert.deepEqual(ownershipGraph(feature, parentVerifies).problems, [sql + " missing verifier"]);

  // A child may only claim what its linked parent claims.
  const widened = sa698();
  widened.P.context = block([{ id: batched, roles: ["contribute", "verify"] }]);
  assert.ok(ownershipGraph(feature, widened).problems.includes("backend claims " + sql + ", which its parent P does not claim"));
  assert.ok(ownershipGraph(feature, { R: task("R", null), a: task("a", "R", { context: block([{ id: "nope", roles: ["verify"] }]) }) })
    .problems.includes("a links unknown feature item nope"));
  // A non-root parent without links claims nothing, as scaffold_tasks enforces: its children cannot claim either.
  const unlinked = sa698();
  unlinked.P.context = "";
  const problems = ownershipGraph(feature, unlinked).problems;
  assert.ok(problems.includes("backend claims " + batched + ", which its parent P does not claim"), JSON.stringify(problems));
  assert.ok(problems.includes("api claims " + sql + ", which its parent P does not claim"), JSON.stringify(problems));
  // The root's children still claim freely.
  assert.deepEqual(ownershipGraph(feature, { R: task("R", null), a: task("a", "R", { context: block([
    { id: batched, roles: ["contribute", "verify"] }, { id: sql, roles: ["contribute", "verify"] }]) }) }).problems, []);
});

test("the objective needs no link and a childless root owns everything", () => {
  const childless = { R: task("R", null, { context: block([{ id: batched, roles: ["verify"] }]) }) };
  const graph = ownershipGraph(feature, childless);
  assert.deepEqual(graph.problems, []);
  for (const item of graph.items) assert.deepEqual([item.contributors, item.verifiers], [["R"], ["R"]]);
  assert.throws(() => ownershipGraph(feature, { a: task("a", "b"), b: task("b", "a") }), /exactly one root/);
  assert.throws(() => ownershipGraph(feature, { a: task("a", null), b: task("b", null) }), /exactly one root/);
  // Scaffold names the root; `add` may create other top-level issues beside it.
  const added = { ...sa698(), extra: task("extra", null, { context: block([{ id: sql, roles: ["verify"] }]) }) };
  added.extra.dependencies = ["backend"];
  const named = ownershipGraph({ ...feature, workflow: { root_id: "R" } }, added);
  assert.equal(named.root, "R");
  assert.deepEqual(named.problems, []);
  assert.deepEqual(roleFor(named, sql, "extra"), { role: "owned" });
  assert.deepEqual(roleFor(named, batched, "extra"), { role: "inherited", owners: ["P", "backend"] });
  assert.throws(() => ownershipGraph(feature, added), /exactly one root/);
  assert.throws(() => ownershipGraph({ ...feature, workflow: { root_id: "missing" } }, added), /exactly one root/);
});

test("the root always owns the objective; a task that links it is an owner beside the root", () => {
  const tasks = sa698();
  tasks.P.context = block([{ id: objective, roles: ["verify"] }, { id: batched, roles: ["contribute", "verify"] }, { id: sql, roles: ["contribute", "verify"] }]);
  tasks.api.context = block([{ id: objective, roles: ["verify"] }, { id: sql, roles: ["verify"] }]);
  const graph = ownershipGraph(feature, tasks);
  assert.deepEqual(graph.problems, []);
  const item = graph.items.find((i) => i.id === objective);
  assert.deepEqual([item.contributors, item.verifiers], [["R"], ["P", "R", "api"]]);
  assert.deepEqual(roleFor(graph, objective, "R"), { role: "owned" });
  assert.deepEqual(roleFor(graph, objective, "api"), { role: "owned" });
  assert.deepEqual(roleFor(graph, objective, "P"), { role: "owned" });
  assert.deepEqual(roleFor(graph, objective, "domain"), { role: "deferred", owners: ["P", "R", "api"] });
  // With no objective links the root is its only owner.
  assert.deepEqual(roleFor(ownershipGraph(feature, sa698()), objective, "P"), { role: "deferred", owners: ["R"] });
});

test("a graph with no links is legacy: the root owns every item", () => {
  const tasks = sa698();
  for (const t of Object.values(tasks)) t.context = "plain";
  const graph = ownershipGraph(feature, tasks);
  assert.equal(graph.legacy, true);
  assert.deepEqual(graph.problems, []);
  assert.deepEqual(roleFor(graph, sql, "domain"), { role: "inherited", owners: ["R"] });
  assert.deepEqual(roleFor(graph, objective, "domain"), { role: "deferred", owners: ["R"] });
  assert.deepEqual(roleFor(graph, sql, "R"), { role: "owned" });
  assert.deepEqual(roleFor(graph, sql, "P"), { role: "inherited", owners: ["R"] });
});

test("roleFor: SA-698.domain sees sibling-owned items as inherited or deferred; owners see them as owned", () => {
  const graph = ownershipGraph(feature, sa698());
  assert.deepEqual(roleFor(graph, objective, "domain"), { role: "deferred", owners: ["R"] });
  assert.deepEqual(roleFor(graph, batched, "domain"), { role: "inherited", owners: ["P", "backend"] });
  assert.deepEqual(roleFor(graph, sql, "domain"), { role: "inherited", owners: ["P", "api", "backend"] });
  assert.deepEqual(roleFor(graph, batched, "backend"), { role: "owned" });
  assert.deepEqual(roleFor(graph, sql, "api"), { role: "owned" });
  assert.deepEqual(roleFor(graph, batched, "api"), { role: "inherited", owners: ["P", "backend"] });
  assert.deepEqual(roleFor(graph, sql, "P"), { role: "owned" });
  for (const id of [objective, batched, sql]) assert.deepEqual(roleFor(graph, id, "R"), { role: "owned" });
  assert.throws(() => roleFor(graph, "unknown", "R"), /unknown feature item/);
  assert.throws(() => roleFor(graph, sql, "nobody"), /unknown task/);
});
