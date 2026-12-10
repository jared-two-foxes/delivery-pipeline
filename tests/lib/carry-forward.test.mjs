import { test } from "node:test";
import assert from "node:assert/strict";
import {
  carryForwardProblem,
  carriedAssessments,
  effectiveReview,
  attemptNormalisations,
  reviewedConductorReview,
} from "../../src/lib/verification/carry-forward.mjs";
import { reviewObligations } from "../../src/lib/verification/obligations.mjs";
import { requirementBlock } from "../../src/lib/verification/result.mjs";

const item = (id, binding = "b-" + id) => ({ id: "requirement:" + id, requirement: id, text: "Text " + id,
  roles: ["contribute", "verify"], binding });
const context = (overrides = {}) => ({
  contractItems: [item("R1"), item("R2")],
  obligations: [{ id: "finding-1", text: "Fix it", source: "review-zero", status: "open" }],
  amendments: [],
  ...overrides,
});
const task = { featureId: "F", taskId: "F", designRef: "sha256:" + "a".repeat(64) };
const source = { head: "h", digest: "d", tree: "t" };
const checks = [{ name: "targeted", command: ["node", "--test", "x.test.mjs"] }];
const args = (overrides = {}) => ({
  task,
  previousAttempt: "sha256:" + "b".repeat(64),
  input: '{"operations":[]}',
  checks,
  deliveryContext: context(),
  ...overrides,
});
const review = (assessments, overrides = {}) => ({
  status: "APPROVED", reason: "REVIEW_COMPLETED", review_id: "review-one", obligation_assessments: assessments, ...overrides,
});
const assess = (id, disposition = "verified", evidence = "Inspected " + id) => ({ obligation_id: id, disposition, evidence });
const previous = (overrides = {}) => ({
  featureInstanceId: "instance",
  task,
  after: source,
  args: args({ previousAttempt: undefined, input: '{"operations":[{"type":"create_file"}]}' }),
  result: { conductor: { review: review([assess("requirement:R1")]) } },
  ...overrides,
});

test("nothing carries unless the retry re-reviews exactly what the previous review saw", () => {
  const cases = [
    [args({ previousAttempt: undefined }), previous(), "no previous attempt"],
    [args({ input: '{"operations":[{"type":"create_file"}]}' }), previous(), "applies operations"],
    [args(), previous({ kind: "issue-handoff" }), "not an executed attempt"],
    [args(), previous({ featureInstanceId: "other" }), "another feature instance"],
    [args(), previous({ task: { ...task, taskId: "G" } }), "another task"],
    [args(), previous({ after: { ...source, tree: "changed" } }), "after-tree"],
    [args({ deliveryContext: context({ contractItems: [item("R1", "rebound"), item("R2")] }) }), previous(), "bindings changed"],
    [args({ deliveryContext: context({ contractItems: [item("R1")] }) }), previous(), "bindings changed"],
    [args({ deliveryContext: context({ obligations: [...context().obligations, { id: "obligation-2", text: "New" }] }) }),
      previous(), "obligations changed"],
    [args({ deliveryContext: context({ amendments: [{ ids: ["requirement:R2"] }] }) }), previous(), "amendments changed"],
    [args({ checks: [{ name: "targeted", command: ["node", "--test", "y.test.mjs"] }] }), previous(), "check definitions changed"],
    // A review that stopped on a provider failure gave no answers worth keeping.
    [args(), previous({ result: { conductor: { review: review([assess("requirement:R1")],
      { status: "INDETERMINATE", reason: "AUTHENTICATION_FAILURE" }) } } }), "neither finished nor stopped on its budget"],
    // One that stopped on its budget is eligible (its answers so far are real), but must still authenticate.
    [args(), previous({ result: { conductor: { review: review([assess("requirement:R1")],
      { status: "INDETERMINATE", reason: "LIMIT_EXCEEDED" }) } } }), "does not authenticate"],
    // A plausible-looking but unauthenticated Conductor result never carries.
    [args(), previous(), "does not authenticate"],
  ];
  for (const [current, prior, expected] of cases) {
    assert.match(carryForwardProblem(prior, current, source, "instance"), new RegExp(expected), expected);
    assert.deepEqual(carriedAssessments(prior, current, source, "instance"), [], expected);
  }
});

test("an obligation whose status the previous review moved to verified does not count as a context change", () => {
  const now = context({ obligations: [{ ...context().obligations[0], status: "independently_verified" }] });
  assert.match(carryForwardProblem(previous(), args({ deliveryContext: now }), source, "instance"), /does not authenticate/);
});

test("any other obligation status transition carries nothing", () => {
  const verified = context({ obligations: [{ ...context().obligations[0], status: "independently_verified" }] });
  const reopened = previous({ args: { ...previous().args, deliveryContext: verified } });
  for (const [prior, status] of [[previous(), "proposed"], [reopened, "open"]]) {
    const now = context({ obligations: [{ ...context().obligations[0], status }] });
    assert.match(carryForwardProblem(prior, args({ deliveryContext: now }), source, "instance"),
      /status changed other than to verified/, status);
  }
  // Unchanged stays eligible (and then needs an authentic result).
  assert.match(carryForwardProblem(reopened, args({ deliveryContext: verified }), source, "instance"), /does not authenticate/);
});

test("carried requirements are not asked again, but stay in the context", () => {
  const carried = [{ obligation_id: "requirement:R1", disposition: "verified", evidence: "Inspected", carried_from: "review-one" }];
  const ids = (a) => reviewObligations(a).map((o) => o.id);
  assert.deepEqual(ids(args()), ["requirement:R1", "requirement:R2", "finding-1"]);
  assert.deepEqual(ids(args({ reviewCarried: carried })), ["requirement:R2", "finding-1"]);
});

test("the current review always wins over a carried assessment, and nothing is upgraded", () => {
  const carried = [{ obligation_id: "requirement:R1", disposition: "verified", evidence: "Inspected", carried_from: "review-one" }];
  const withCarried = args({ reviewCarried: carried });
  // Not assessed now: the carried verification counts.
  const merged = effectiveReview(review([assess("requirement:R2")], { review_id: "review-two" }), withCarried);
  assert.deepEqual(merged.obligation_assessments.map((a) => [a.obligation_id, a.carried_from ?? null]),
    [["requirement:R2", null], ["requirement:R1", "review-one"]]);
  // Assessed now (even under a recognisable non-canonical spelling): the current answer stands.
  for (const spelled of ["requirement:R1", "R1"]) {
    const current = effectiveReview(review([assess(spelled, "unresolved", "Still wrong"), assess("requirement:R2")]), withCarried);
    assert.deepEqual(current.obligation_assessments.map((a) => a.disposition), ["unresolved", "verified"], spelled);
  }
  // Without carried assessments the review is untouched.
  const plain = review([assess("requirement:R2")]);
  assert.equal(effectiveReview(plain, args()), plain);
});

test("the post-review gate counts carried verifications and still blocks on what is open", () => {
  const conductor = { review: review([assess("requirement:R2"), assess("finding-1")], { review_id: "review-two" }) };
  const carried = [{ obligation_id: "requirement:R1", disposition: "verified", evidence: "Inspected", carried_from: "review-one" }];
  const block = (a) => requirementBlock(effectiveReview(conductor.review, a), a);
  assert.deepEqual(block(args()).ids, ["requirement:R1"]);
  assert.equal(block(args({ reviewCarried: carried })), null);
});

test("a carried assessment keeps the spelling the verifying review used, and the completing receipt records it", () => {
  // The previous review counted a bare `R1`; the retry verified R2. (Deriving the carried set from an
  // authenticated previous attempt is covered end to end in automatic-commit.test.mjs.)
  const carried = [{ obligation_id: "requirement:R1", disposition: "verified", evidence: "Inspected R1",
    carried_from: "review-one", assessed_as: "R1" }];
  const current = { conductor: { review: review([assess("requirement:R2")], { review_id: "review-two" }) } };
  assert.deepEqual(attemptNormalisations(args({ reviewCarried: carried }), current), [
    { requirement: "R1", canonical: "requirement:R1", assessed_as: "R1", carried_from: "review-one" },
  ]);
  // A carried assessment that was answered exactly records nothing.
  const { assessed_as: _spelling, ...exact } = carried[0];
  assert.deepEqual(attemptNormalisations(args({ reviewCarried: [exact] }), current), []);
  // The retry's own answer wins over the carried one, spelling included.
  const answeredNow = { conductor: { review: review([assess("requirement:R1"), assess("requirement:R2")]) } };
  assert.deepEqual(attemptNormalisations(args({ reviewCarried: carried }), answeredNow), []);
});

test("receipt normalisations are read from the reviewed result, however a later precondition wrapped it", () => {
  const reviewed = { status: "PASSED", conductor: { review: review([assess("R1"), assess("requirement:R2")]) } };
  const expected = [{ requirement: "R1", canonical: "requirement:R1", assessed_as: "R1" }];
  assert.deepEqual(attemptNormalisations(args(), reviewed), expected);
  // A snapshot change, then a HEAD change, each wrap the result they block.
  const snapshot = { status: "BLOCKED", reason: "REVIEW_SNAPSHOT_CHANGED", actualResult: reviewed };
  const head = { status: "BLOCKED", reason: "HEAD_CHANGED", actualResult: snapshot };
  for (const wrapped of [snapshot, head]) {
    assert.equal(reviewedConductorReview(wrapped), reviewed.conductor.review);
    assert.deepEqual(attemptNormalisations(args(), wrapped), expected, wrapped.reason);
  }
  assert.deepEqual(attemptNormalisations(args(), { status: "BLOCKED", reason: "HEAD_CHANGED" }), []);
  // Any depth of wrapping, and a wrapper cycle ends the walk rather than looping.
  let deep = reviewed;
  for (let i = 0; i < 20; i++) deep = { status: "BLOCKED", reason: "HEAD_CHANGED", actualResult: deep };
  assert.deepEqual(attemptNormalisations(args(), deep), expected);
  const cycle = { status: "BLOCKED", reason: "HEAD_CHANGED" };
  cycle.actualResult = cycle;
  assert.equal(reviewedConductorReview(cycle), undefined);
});

test("a budget-stopped review is judged on the answers it gave, with or without an unanswered list", () => {
  const stopped = (assessments, extra = {}) =>
    review(assessments, { status: "INDETERMINATE", reason: "LIMIT_EXCEEDED", ...extra });
  // R1 explicitly unresolved, R2 missing, and no unanswered_obligations list at all.
  const partial = requirementBlock(stopped([assess("requirement:R1", "unresolved", "R1 still prints the old text")]), args());
  assert.equal(partial.reason, "REQUIREMENT_UNRESOLVED");
  assert.deepEqual(partial.ids, ["requirement:R1", "requirement:R2"]);
  assert.deepEqual([partial.unresolved, partial.unassessed], [["requirement:R1"], ["requirement:R2"]]);
  assert.match(partial.message, /requirement:R1 \[unresolved\]: "R1 still prints the old text"/);
  assert.match(partial.message, /stopped \(LIMIT_EXCEEDED\)/);
  assert.match(partial.message, /Also not assessed: requirement:R2.*with a raised reviewMaxTurns or reviewMaxToolCalls$/);
  // An empty unanswered list no longer hides the missing ids.
  for (const extra of [{}, { unanswered_obligations: [] }]) {
    const missing = requirementBlock(stopped([assess("requirement:R1")], extra), args());
    assert.equal(missing.reason, "REQUIREMENTS_UNASSESSED", JSON.stringify(extra));
    assert.deepEqual(missing.ids, ["requirement:R2"]);
    assert.match(missing.message, /with a raised reviewMaxTurns or reviewMaxToolCalls$/);
  }
  // A carried verification counts: only what is still open is named.
  const carried = [{ obligation_id: "requirement:R1", disposition: "verified", evidence: "Inspected", carried_from: "review-one" }];
  assert.deepEqual(requirementBlock(stopped([]), args({ reviewCarried: carried })).ids, ["requirement:R2"]);
  // Everything verified before the stop: the stop keeps its own classification.
  assert.equal(requirementBlock(stopped([assess("requirement:R1"), assess("requirement:R2")]), args()), null);
  // A provider failure is not judged on missing answers; only an unanswered list it returns names ids.
  const provider = (extra) => review([], { status: "INDETERMINATE", reason: "AUTHENTICATION_FAILURE", ...extra });
  assert.equal(requirementBlock(provider({}), args()), null);
  assert.deepEqual(requirementBlock(provider({ unanswered_obligations: ["requirement:R2"] }), args()).ids, ["requirement:R2"]);
});
