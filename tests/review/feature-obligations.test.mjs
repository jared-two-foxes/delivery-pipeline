// SA-702.review-scope: only what an issue owns becomes a review.request/v2 obligation; inherited and deferred feature
// items stay context, and the review instruction blocks only on owned items or on a breach of an inherited one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deliveryContractItems, renderContext, ROLE_INSTRUCTION } from "../../src/lib/delivery-state/delivery-context.mjs";
import { featureItems, encodeOwnership } from "../../src/lib/verification/feature-ownership.mjs";
import { reviewObligations } from "../../src/lib/verification/obligations.mjs";
import { ownedFeatureItems, reservedAssessmentIds, unverifiedFeatureItems } from "../../src/lib/verification/requirements.mjs";
import { requirementBlock } from "../../src/lib/verification/result.mjs";

const definition = { objective: "GET handlers return PeriodView", constraints: ["Batched extension query", "SQL filter agrees with Rust"] };
const [objective, batched, sql] = featureItems(definition).map((i) => i.id);
const block = (links) => "Context." + encodeOwnership(links);
const node = (id, parent, extra = {}) => ({ id, parent_id: parent, dependencies: [], context: "", ...extra });
// SA-698 shape: root R, parent P with leaves domain, backend and api.
const feature = () => ({ ...definition, tasks: {
  R: node("R", null),
  P: node("P", "R", { context: block([{ id: objective, roles: ["verify"] }, { id: batched, roles: ["contribute", "verify"] }, { id: sql, roles: ["contribute", "verify"] }]) }),
  domain: node("domain", "P"),
  backend: node("backend", "P", { context: block([{ id: batched, roles: ["contribute", "verify"] }, { id: sql, roles: ["contribute"] }]) }),
  api: node("api", "P", { dependencies: ["backend"], context: block([{ id: objective, roles: ["verify"] }, { id: sql, roles: ["verify"] }]) }),
} });
const issue = { acceptance_criteria: ["Pure types and rules"], constraints: ["No IO"] };
const requirements = [
  { id: "SA-698.domain", text: "Types exist", roles: ["contribute", "verify"], contributors: ["domain"], verifiers: ["domain"] },
  { id: "SA-698.api", text: "Routes wired", roles: [], contributors: ["api"], verifiers: ["P", "api"] },
];
const context = (taskId, obligations = []) => ({
  contractItems: deliveryContractItems(feature(), issue, { taskId }, requirements.map((r) => ({
    ...r, roles: [...(r.contributors.includes(taskId) ? ["contribute"] : []), ...(r.verifiers.includes(taskId) ? ["verify"] : [])] }))),
  obligations,
});
const ids = (taskId, obligations) => reviewObligations({ deliveryContext: context(taskId, obligations) }).map((o) => o.id);
const verified = (id) => ({ obligation_id: id, disposition: "verified", evidence: "Inspected the change" });

test("a leaf that owns no feature item gets none as an obligation (SA-698.domain shape)", () => {
  assert.deepEqual(ids("domain"), ["requirement:SA-698.domain"]);
  // An APPROVED review that answers only that requirement leaves nothing unverified: no annotate is needed.
  const review = { status: "APPROVED", obligation_assessments: [verified("requirement:SA-698.domain")] };
  const args = { deliveryContext: context("domain") };
  assert.equal(requirementBlock(review, args), null);
  assert.deepEqual(unverifiedFeatureItems(args.deliveryContext, review), []);
});

test("owned feature items are obligations after the requirements and before dynamic findings, in a fixed order", () => {
  const finding = [{ id: "finding-1", text: "Fix it", status: "open" }];
  assert.deepEqual(ids("R", finding), [objective, batched, sql, "finding-1"]);
  assert.deepEqual(ids("P"), ["requirement:SA-698.api", objective, batched, sql]);
  assert.deepEqual(ids("api"), ["requirement:SA-698.api", objective, sql], "the verifier owns what it verifies");
  assert.deepEqual(ids("backend"), [batched, sql]);
  assert.deepEqual(ids("api"), ids("api"), "deterministic");
  const [question] = reviewObligations({ deliveryContext: context("backend") });
  assert.match(question.question, /feature constraint \(owned by this issue\)\? Batched extension query$/);
  const root = reviewObligations({ deliveryContext: context("R") })[0];
  assert.match(root.question, /feature objective \(owned by this issue\)\? GET handlers return PeriodView$/);
});

test("inherited and deferred items are context only: never obligations and never required", () => {
  const leaf = context("api");
  const inherited = leaf.contractItems.find((i) => i.id === batched);
  assert.equal(inherited.role, "inherited");
  assert.ok(!ownedFeatureItems(leaf).some((i) => i.id === batched));
  assert.ok(reservedAssessmentIds(leaf).includes(batched), "an exact answer to it is still never read as a requirement");
  const review = { status: "APPROVED", obligation_assessments: [verified("requirement:SA-698.api"), verified(objective), verified(sql)] };
  assert.deepEqual(unverifiedFeatureItems(leaf, review), []);
});

test("the task gate needs an evidenced verified assessment for each owned feature item", () => {
  const c = context("backend");
  assert.deepEqual(unverifiedFeatureItems(c, { obligation_assessments: [] }),
    [{ id: batched, assessed: "not assessed" }, { id: sql, assessed: "not assessed" }]);
  const answers = [
    { obligation_id: batched, disposition: "not_applicable", evidence: "Another issue" },
    { obligation_id: sql, disposition: "verified", evidence: " " },
  ];
  assert.deepEqual(unverifiedFeatureItems(c, { obligation_assessments: answers }),
    [{ id: batched, assessed: "not_applicable" }, { id: sql, assessed: "verified without evidence" }]);
  assert.deepEqual(unverifiedFeatureItems(c, { obligation_assessments: [verified(batched), verified(batched), verified(sql)] }),
    [{ id: batched, assessed: "assessed more than once" }]);
  assert.deepEqual(unverifiedFeatureItems(c, { obligation_assessments: [verified(batched), verified(sql)] }), []);
});

test("an owned feature item an approved amendment replaced is neither asked nor required", () => {
  const amended = { ...context("backend"), amendments: [{ ids: [sql] }] };
  assert.deepEqual(reviewObligations({ deliveryContext: amended }).map((o) => o.id), [batched]);
  assert.deepEqual(unverifiedFeatureItems(amended, { obligation_assessments: [verified(batched)] }), []);
});

test("a context retained before roles existed keeps its exact obligations and instruction", () => {
  const legacy = context("R");
  for (const item of legacy.contractItems) { delete item.role; delete item.owners; }
  assert.deepEqual(reviewObligations({ deliveryContext: legacy }).map((o) => o.id), []);
  assert.deepEqual(ownedFeatureItems(legacy), []);
});

test("the review instruction scopes blocking to owned items and inherited breaches", () => {
  const base = { original: "Original", design: { reference: "d", summary: "s", verification: "v", approval: "a" },
    verification: [], amendments: [], updates: [] };
  const rendered = renderContext({ ...base, ...context("domain") });
  assert.ok(rendered.endsWith(ROLE_INSTRUCTION));
  assert.match(ROLE_INSTRUCTION, /Block only on what this issue owns/);
  assert.match(ROLE_INSTRUCTION, /`inherited`.*must not break.*ordinary blocking finding/s);
  assert.match(ROLE_INSTRUCTION, /`deferred` items.*sibling issue owns.*not findings and need no response/s);
  assert.match(ROLE_INSTRUCTION, /never `unresolved`.*non-blocking informational note/s);
  const legacy = context("domain");
  for (const item of legacy.contractItems) { delete item.role; delete item.owners; }
  assert.ok(!renderContext({ ...base, ...legacy }).includes(ROLE_INSTRUCTION));
});
