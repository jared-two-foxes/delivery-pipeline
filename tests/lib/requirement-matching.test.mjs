import { test } from "node:test";
import assert from "node:assert/strict";
import {
  requirementMatchKey,
  resolveRequirementAssessments,
  requirementNormalisations,
  unverifiedRequirements,
  reservedAssessmentIds,
} from "../../src/lib/verification/requirements.mjs";
import { requirementBlock } from "../../src/lib/verification/result.mjs";
import { unverifiedObligations } from "../../src/lib/verification/obligations.mjs";

const item = (id) => ({ id: "requirement:" + id, requirement: id, text: id, roles: ["contribute"] });
const assess = (id, disposition = "verified", evidence = "Inspected the change") => ({ obligation_id: id, disposition, evidence });
const resolve = (items, assessments) => resolveRequirementAssessments(items, { obligation_assessments: assessments });

test("match keys ignore the requirement: prefix, case and surrounding whitespace", () => {
  assert.equal(requirementMatchKey("requirement:SA-698.Needs-Attention"), "sa-698.needs-attention");
  assert.equal(requirementMatchKey("  Requirement : SA-698.needs-attention "), "sa-698.needs-attention");
  assert.equal(requirementMatchKey("SA-698.needs-attention"), "sa-698.needs-attention");
  assert.equal(requirementMatchKey("requirement:"), null);
  assert.equal(requirementMatchKey(42), null);
});

test("1.1 an exact canonical id resolves with no normalisation", () => {
  const r = resolve([item("SA-1.a")], [assess("requirement:SA-1.a")]);
  assert.equal(r.byId.get("requirement:SA-1.a").assessedAs, null);
  assert.deepEqual(r.normalisations, []);
});

test("1.1 a missing prefix, other case or whitespace resolves and records the normalisation", () => {
  for (const spelled of ["SA-1.a", "sa-1.A", "  requirement:SA-1.a  ", "REQUIREMENT:sa-1.a", "requirement : SA-1.a"]) {
    const r = resolve([item("SA-1.a"), item("SA-1.b")], [assess(spelled), assess("requirement:SA-1.b")]);
    assert.equal(r.byId.get("requirement:SA-1.a").assessment.obligation_id, spelled, spelled);
    assert.deepEqual(r.normalisations, [{ requirement: "SA-1.a", canonical: "requirement:SA-1.a", assessed_as: spelled }]);
    assert.deepEqual(unverifiedRequirements([item("SA-1.a"), item("SA-1.b")],
      { obligation_assessments: [assess(spelled), assess("requirement:SA-1.b")] }), []);
  }
});

test("an exact match always wins over a normalised one", () => {
  const r = resolve([item("SA-1.a")], [assess("SA-1.a", "unresolved"), assess("requirement:SA-1.a")]);
  assert.equal(r.byId.get("requirement:SA-1.a").assessment.disposition, "verified");
  assert.deepEqual(r.normalisations, []);
});

test("1.2 an id matching no required id is not assessed", () => {
  const items = [item("SA-1.a")];
  const r = resolve(items, [assess("SA-1.b"), assess("requirement:"), assess("feature_criterion_0")]);
  assert.equal(r.byId.size, 0);
  assert.deepEqual(unverifiedRequirements(items, { obligation_assessments: [assess("SA-1.b")] })
    .map((x) => [x.id, x.assessed]), [["requirement:SA-1.a", "not assessed"]]);
});

test("1.2 an id matching more than one required id is never guessed", () => {
  const items = [item("SA-1.a"), item("sa-1.A")];
  const r = resolve(items, [assess("SA-1.A")]);
  assert.equal(r.byId.size, 0);
  assert.deepEqual(r.normalisations, []);
  assert.equal(unverifiedRequirements(items, { obligation_assessments: [assess("SA-1.A")] }).length, 2);
  // Exact ids still resolve even when their keys collide.
  assert.equal(resolve(items, [assess("requirement:SA-1.a")]).byId.size, 1);
});

test("1.2 a required id claimed by two exact assessments is not assessed, in either order", () => {
  const items = [item("SA-1.a")];
  for (const pair of [
    [assess("requirement:SA-1.a"), assess("requirement:SA-1.a", "unresolved")],
    [assess("requirement:SA-1.a", "unresolved"), assess("requirement:SA-1.a")],
    [assess("requirement:SA-1.a"), assess("requirement:SA-1.a")],
  ]) {
    assert.equal(resolve(items, pair).byId.size, 0);
    assert.deepEqual(unverifiedRequirements(items, { obligation_assessments: pair }).map((x) => x.assessed), ["not assessed"]);
    // A further non-canonical claim cannot settle a contested requirement either.
    assert.equal(resolve(items, [...pair, assess("SA-1.a")]).byId.size, 0);
  }
});

test("1.2 a required id claimed by two non-canonical assessments is not assessed", () => {
  const items = [item("SA-1.a")];
  const r = resolve(items, [assess("SA-1.a"), assess("sa-1.a", "unresolved")]);
  assert.equal(r.byId.size, 0);
  assert.deepEqual(unverifiedRequirements(items, { obligation_assessments: [assess("SA-1.a"), assess("sa-1.a")] })
    .map((x) => x.assessed), ["not assessed"]);
});

test("a normalised assessment keeps its disposition and evidence rules", () => {
  const items = [item("SA-1.a")];
  const open = (a) => unverifiedRequirements(items, { obligation_assessments: [a] }).map((x) => x.assessed);
  assert.deepEqual(open(assess("SA-1.a", "not_applicable")), ["not_applicable"]);
  assert.deepEqual(open(assess("SA-1.a", "unresolved")), ["unresolved"]);
  assert.deepEqual(open({ obligation_id: "SA-1.a", disposition: "verified", evidence: " " }), ["verified without evidence"]);
});

test("only requirement: items are normalised; any other id needs an exact match", () => {
  // A requirement whose own id resembles a finding is still a requirement: its key resolves.
  assert.equal(resolve([item("finding-abc")], [assess("FINDING-ABC")]).byId.size, 1);
  // An item without the requirement: prefix is never matched by a normalised form ...
  const finding = { id: "finding-abc", text: "f", roles: ["contribute"] };
  for (const spelled of ["FINDING-ABC", " finding-abc ", "requirement:finding-abc"])
    assert.equal(resolve([finding], [assess(spelled)]).byId.size, 0, spelled);
  // ... only by its exact id.
  assert.equal(resolve([finding], [assess("finding-abc")]).byId.get("finding-abc").assessedAs, null);
  assert.equal(resolve([], [assess("finding-abc")]).byId.size, 0);
});

test("requirementNormalisations reads a delivery context's required items", () => {
  const context = { contractItems: [item("SA-1.a"), { ...item("SA-1.z"), roles: [] }, { id: "feature_objective-x", text: "o" }] };
  assert.deepEqual(requirementNormalisations(context, { obligation_assessments: [assess("SA-1.a"), assess("SA-1.z")] }),
    [{ requirement: "SA-1.a", canonical: "requirement:SA-1.a", assessed_as: "SA-1.a" }]);
  assert.deepEqual(requirementNormalisations(undefined, undefined), []);
});

test("1.2 an exact answer to another requested obligation is never also a requirement's spelling", () => {
  // A task holding both an open finding `finding-abc` and the requirement `requirement:finding-abc`: a review that
  // answers only `finding-abc` has assessed the finding, not the requirement.
  const items = [{ ...item("finding-abc"), roles: ["contribute", "verify"] }];
  const context = {
    contractItems: [{ id: "feature_objective-x", text: "o" }, ...items],
    obligations: [{ id: "finding-abc", text: "Fix it", source: "review-zero", status: "open" }],
  };
  const reserved = reservedAssessmentIds(context);
  assert.deepEqual(reserved, ["finding-abc", "feature_objective-x"]);
  const review = { status: "APPROVED", reason: "REVIEW_COMPLETED", obligation_assessments: [assess("finding-abc")] };
  assert.equal(resolveRequirementAssessments(items, review, reserved).byId.size, 0);
  assert.deepEqual(unverifiedRequirements(items, review, reserved).map((r) => [r.id, r.assessed]),
    [["requirement:finding-abc", "not assessed"]]);
  assert.deepEqual(requirementNormalisations(context, review), []);
  // The task gate: the finding closes, and the requirement stays not assessed.
  const args = { deliveryContext: context };
  assert.deepEqual(unverifiedObligations(args, review), []);
  const block = requirementBlock(review, args);
  assert.equal(block.reason, "REQUIREMENTS_UNASSESSED");
  assert.deepEqual(block.ids, ["requirement:finding-abc"]);
  // Answering both exactly settles both.
  const both = { ...review, obligation_assessments: [assess("finding-abc"), assess("requirement:finding-abc")] };
  assert.equal(requirementBlock(both, args), null);
  // Without the other obligation in scope the bare id is still recognised (1.1 is unchanged).
  assert.equal(resolveRequirementAssessments(items, review).byId.get("requirement:finding-abc").assessedAs, "finding-abc");
});
