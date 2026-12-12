import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deliveryContractItems, refreshContractRoles, refreshRequirementItems, featureContractSummary, renderContext,
  validContextContinuation,
} from "../../src/lib/delivery-state/delivery-context.mjs";
import { featureItems, encodeOwnership } from "../../src/lib/verification/feature-ownership.mjs";

const definition = { objective: "GET handlers return PeriodView", constraints: ["Batched extension query", "SQL filter agrees with Rust"] };
const [objective, batched, sql] = featureItems(definition).map((i) => i.id);
const block = (links) => "Context." + encodeOwnership(links);
const node = (id, parent, extra = {}) => ({ id, parent_id: parent, dependencies: [], context: "", ...extra });
// SA-698 shape: root R, parent P with leaves domain, backend and api.
const tasks = () => ({
  R: node("R", null),
  P: node("P", "R", { context: block([{ id: objective, roles: ["verify"] }, { id: batched, roles: ["contribute", "verify"] }, { id: sql, roles: ["contribute", "verify"] }]) }),
  domain: node("domain", "P"),
  backend: node("backend", "P", { context: block([{ id: batched, roles: ["contribute", "verify"] }, { id: sql, roles: ["contribute"] }]) }),
  api: node("api", "P", { dependencies: ["backend"], context: block([{ id: objective, roles: ["verify"] }, { id: sql, roles: ["verify"] }]) }),
});
const feature = () => ({ ...definition, tasks: tasks() });
const issue = { acceptance_criteria: ["Pure types and rules"], constraints: ["No IO"] };
const requirements = [
  { id: "SA-698.domain", text: "Types exist", roles: ["contribute", "verify"], contributors: ["domain"], verifiers: ["domain"] },
  { id: "SA-698.api", text: "Routes wired", roles: [], contributors: ["api"], verifiers: ["P", "api"] },
];
const roles = (items) => Object.fromEntries(items.map((i) => [i.id, i.owners ? [i.role, i.owners] : [i.role]]));

test("every contract item carries exactly one role; inherited and deferred items name their owners", () => {
  const items = deliveryContractItems(feature(), issue, { taskId: "domain" }, requirements);
  for (const item of items) {
    assert.ok(["owned", "inherited", "deferred"].includes(item.role), item.id);
    assert.equal(item.role === "owned", !("owners" in item), item.id);
    if (item.owners) assert.ok(item.owners.length > 0, item.id);
  }
  const r = roles(items);
  // SA-698.domain: the objective and the sibling-owned constraints are not this leaf's to deliver.
  assert.deepEqual(r[objective], ["deferred", ["P", "R", "api"]]);
  assert.deepEqual(r[batched], ["inherited", ["P", "backend"]]);
  assert.deepEqual(r[sql], ["inherited", ["P", "api", "backend"]]);
  assert.deepEqual(r["requirement:SA-698.domain"], ["owned"]);
  assert.deepEqual(r["requirement:SA-698.api"], ["deferred", ["P", "api"]]);
  for (const item of items.filter((i) => i.id.startsWith("issue_"))) assert.equal(item.role, "owned");
});

test("parent, root and verifying-issue contexts own the integrated objective and constraints they cover", () => {
  const r = (taskId) => roles(deliveryContractItems(feature(), issue, { taskId }, []));
  assert.deepEqual([r("R")[objective], r("R")[batched], r("R")[sql]], [["owned"], ["owned"], ["owned"]]);
  assert.deepEqual([r("P")[batched], r("P")[sql]], [["owned"], ["owned"]]);
  assert.deepEqual(r("P")[objective], ["owned"], "P is an ancestor of api, which verifies the objective");
  assert.deepEqual([r("api")[objective], r("api")[sql]], [["owned"], ["owned"]]);
  assert.deepEqual(r("api")[batched], ["inherited", ["P", "backend"]]);
  assert.deepEqual([r("backend")[batched], r("backend")[sql]], [["owned"], ["owned"]]);
});

test("a legacy graph and a caller without the graph keep the root, or the only issue, owning everything", () => {
  const legacy = feature();
  for (const t of Object.values(legacy.tasks)) t.context = "plain";
  const r = roles(deliveryContractItems(legacy, issue, { taskId: "domain" }, []));
  assert.deepEqual([r[objective], r[batched]], [["deferred", ["R"]], ["inherited", ["R"]]]);
  const alone = roles(deliveryContractItems(definition, issue, { taskId: "T" }, []));
  assert.deepEqual([alone[objective], alone[batched], alone[sql]], [["owned"], ["owned"], ["owned"]]);
});

test("the feature contract summary states each objective, requirement and constraint with its role", () => {
  const items = deliveryContractItems(feature(), issue, { taskId: "domain" }, requirements);
  const summary = featureContractSummary(feature(), items);
  assert.deepEqual(summary.objective, { id: objective, text: definition.objective, role: "deferred", owners: ["P", "R", "api"] });
  assert.deepEqual(summary.constraints.map((c) => [c.id, c.role, c.owners]),
    [[batched, "inherited", ["P", "backend"]], [sql, "inherited", ["P", "api", "backend"]]]);
  assert.deepEqual(summary.requirements.map((q) => [q.id, q.roles, q.role]),
    [["SA-698.domain", ["contribute", "verify"], "owned"], ["SA-698.api", [], "deferred"]]);
});

test("a retained context without roles is refreshed once, recorded as an update, and still continues", () => {
  const items = deliveryContractItems(feature(), issue, { taskId: "domain" }, requirements);
  const strip = ({ role, owners, ...rest }) => rest;
  const old = {
    schema: "pi.delivery-context/v1", original: "Original text",
    design: { reference: "sha256:" + "a".repeat(64), summary: "s", verification: "v", approval: "a" },
    obligations: [{ id: "finding-1", text: "x", status: "open", source: "r" }],
    updates: [{ kind: "annotate", text: "earlier", reason: "r" }],
    contractItems: items.map(strip),
  };
  const refreshed = refreshContractRoles(old, items);
  assert.notEqual(refreshed, old);
  assert.deepEqual(refreshed.contractItems, items);
  assert.deepEqual(refreshed.contractItems.map((i) => [i.id, i.text]), old.contractItems.map((i) => [i.id, i.text]));
  assert.equal(refreshed.original, old.original);
  assert.deepEqual(refreshed.obligations, old.obligations);
  assert.deepEqual(refreshed.updates.map((u) => u.kind), ["annotate", "revise_contract_roles"]);
  const recorded = JSON.parse(refreshed.updates[1].text);
  assert.deepEqual(recorded.find((c) => c.id === sql), { id: sql, role: "inherited", owners: ["P", "api", "backend"] });
  assert.deepEqual(old.contractItems, items.map(strip), "the persisted context itself is not mutated");
  // Idempotent: a context whose roles already match is returned as is.
  assert.equal(refreshContractRoles(refreshed, items), refreshed);
  // The refresh is an append-only continuation of the retained context.
  const previous = { args: { deliveryContext: old, requirements: renderContext(old) } };
  assert.equal(validContextContinuation(previous, { deliveryContext: refreshed, requirements: renderContext(refreshed) }), true);
  // A changed mapping after an approved redesign is recorded the same way.
  const moved = feature();
  moved.tasks.domain.context = block([{ id: batched, roles: ["contribute", "verify"] }]);
  moved.tasks.backend.context = block([{ id: sql, roles: ["contribute"] }]);
  const again = refreshContractRoles(refreshed, deliveryContractItems(moved, issue, { taskId: "domain" }, requirements));
  assert.deepEqual(JSON.parse(again.updates.at(-1).text).map((c) => [c.id, c.role]), [[batched, "owned"]]);
});

test("a requirement no issue holds falls to the feature root, so a deferred item always names an owner", () => {
  const unheld = [{ id: "SA-698.x", text: "Unmapped", roles: [], contributors: [], verifiers: [] }];
  const req = (taskId, reqs = unheld) => deliveryContractItems(feature(), issue, { taskId }, reqs)
    .filter((i) => typeof i.requirement === "string").map((i) => [i.role, i.owners]);
  assert.deepEqual(req("domain"), [["deferred", ["R"]]]);
  assert.deepEqual(req("R"), [["owned", undefined]], "the root holds what no issue holds");
  // Without contributor and verifier sets the root still names the owner.
  assert.deepEqual(req("domain", [{ id: "SA-698.y", text: "No sets", roles: [] }]), [["deferred", ["R"]]]);
  // A caller without the graph treats the task as the only issue, which therefore owns it.
  const alone = deliveryContractItems(definition, issue, { taskId: "T" }, unheld).find((i) => i.requirement);
  assert.equal(alone.role, "owned");
  for (const taskId of ["domain", "backend", "api", "P"])
    for (const i of deliveryContractItems(feature(), issue, { taskId }, [...requirements, ...unheld]))
      if (i.role !== "owned") assert.ok(i.owners?.length > 0, taskId + " " + i.id);
});

test("an invalid ownership mapping is refused before any contract role is derived", () => {
  // The SQL constraint has no contributor or verifier: no issue's contract items can be built from this mapping.
  const partial = feature();
  partial.tasks.P.context = block([{ id: batched, roles: ["contribute", "verify"] }]);
  partial.tasks.backend.context = block([{ id: batched, roles: ["contribute", "verify"] }]);
  partial.tasks.api.context = block([{ id: objective, roles: ["verify"] }]);
  for (const taskId of ["R", "P", "domain", "backend", "api"])
    assert.throws(() => deliveryContractItems(partial, issue, { taskId }, requirements),
      new RegExp("FEATURE_OWNERSHIP_INVALID: .*" + sql + " missing contributor; " + sql + " missing verifier"));
  // A child claiming an item its parent does not claim is refused the same way.
  const widened = feature();
  widened.tasks.P.context = block([{ id: objective, roles: ["verify"] }, { id: batched, roles: ["contribute", "verify"] }]);
  widened.tasks.domain.context = block([{ id: sql, roles: ["contribute", "verify"] }]);
  assert.throws(() => deliveryContractItems(widened, issue, { taskId: "domain" }, requirements),
    /FEATURE_OWNERSHIP_INVALID: .*domain claims feature_constraint_1-\w+, which its parent P does not claim/);
  // Valid and legacy mappings are unaffected.
  assert.doesNotThrow(() => deliveryContractItems(feature(), issue, { taskId: "domain" }, requirements));
  const legacy = feature();
  for (const t of Object.values(legacy.tasks)) t.context = "plain";
  assert.doesNotThrow(() => deliveryContractItems(legacy, issue, { taskId: "domain" }, requirements));
});

test("a retained context's requirement items get their roles through prepareDelivery's refresh sequence", () => {
  const items = deliveryContractItems(feature(), issue, { taskId: "domain" }, requirements);
  const strip = ({ role, owners, ...rest }) => rest;
  const old = {
    schema: "pi.delivery-context/v1", original: "Original text",
    design: { reference: "sha256:" + "a".repeat(64), summary: "s", verification: "v", approval: "a" },
    obligations: [], updates: [], contractItems: items.map(strip),
  };
  // The requirement mapping is unchanged, so refreshRequirementItems keeps the context (it compares without roles)...
  const mapped = refreshRequirementItems(old, requirements);
  assert.equal(mapped, old);
  // ...and refreshContractRoles, which covers every contract item including requirements, adds their roles.
  const refreshed = refreshContractRoles(mapped, items);
  const reqs = refreshed.contractItems.filter((i) => typeof i.requirement === "string");
  assert.deepEqual(reqs.map((i) => [i.id, i.role, i.owners]), [
    ["requirement:SA-698.domain", "owned", undefined],
    ["requirement:SA-698.api", "deferred", ["P", "api"]],
  ]);
  assert.deepEqual(refreshed.contractItems, items);
  const recorded = JSON.parse(refreshed.updates.at(-1).text);
  assert.deepEqual(recorded.filter((c) => c.id.startsWith("requirement:")),
    [{ id: "requirement:SA-698.domain", role: "owned" }, { id: "requirement:SA-698.api", role: "deferred", owners: ["P", "api"] }]);
  assert.deepEqual(refreshed.contractItems.map(({ id, text }) => [id, text]), old.contractItems.map(({ id, text }) => [id, text]));
  assert.equal(refreshContractRoles(refreshRequirementItems(refreshed, requirements), items), refreshed, "idempotent");
});

test("the rendered review context shows every item's role", () => {
  const items = deliveryContractItems(feature(), issue, { taskId: "domain" }, requirements);
  const c = { schema: "pi.delivery-context/v1", original: "o",
    design: { reference: "sha256:" + "a".repeat(64), summary: "s", verification: "v", approval: "a" },
    obligations: [], updates: [], contractItems: items };
  const json = JSON.parse(renderContext(c).split("\n").find((l) => l.startsWith('{"design":')));
  assert.deepEqual(json.contractItems.map((i) => i.role).filter((r) => !r), []);
  assert.deepEqual(json.contractItems.find((i) => i.id === sql).owners, ["P", "api", "backend"]);
});
