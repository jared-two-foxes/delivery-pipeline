// Carry forward a previous review's verified requirement assessments into a verification-only retry.
//
// A review that approves the change but leaves some required `requirement:` ids unassessed (or stops before
// answering them) blocks with REQUIREMENTS_UNASSESSED. Its recovery is a verification-only retry: no
// operations, the same tree, the same context. Asking the next review to assess every requirement again would
// throw away the answers already given, so this module keeps the ones the previous review explicitly
// verified, and the next review is asked only about the rest.
//
// Nothing is ever carried unless the retry reviews exactly what the previous review saw:
//  - this attempt applies no operations and continues `previousAttempt`, which the adapter has already
//    established is the latest attempt of this task, on this feature instance, with an after-tree equal to
//    the current source;
//  - the previous attempt's review boundary (the snapshot its review examined) is that same after-tree, so
//    answers given about a tree that changed during review never carry onto the changed tree;
//  - the previous attempt's Conductor result re-derives from its own retained outputs and its review either
//    finished (REVIEW_COMPLETED) or stopped on its own budget (REVIEW_BUDGET_STOPS), so its assessments are
//    answers that review actually gave (a provider or network failure carries nothing);
//  - the requirement items (text, roles and bindings), the obligations (by id, text, source and path; their
//    status may only have moved to verified by that same review), the amendments and the check definitions
//    are all unchanged.
// Only a `verified` assessment with evidence carries; `unresolved`, `not_applicable`, an assessment without
// evidence and no assessment never do. Carried assessments are tagged `carried_from` with the review that
// made them, so requirement evidence cites that review. Open non-requirement obligations need no carrying:
// the delivery context already marks the ones a completed review verified.
import { isDeepStrictEqual as equal } from "node:util";
import {
  requiredRequirements, requirementItems, resolveRequirementAssessments, reservedAssessmentIds, requirementNormalisations,
  requirementMatchKey,
} from "./requirements.mjs";
import { verificationChecks } from "./checks.mjs";
import { authenticNormalized } from "./workflow.mjs";

const text = (v) => typeof v === "string" && v.trim() && !v.includes("\0");
/**
 * Reasons an INDETERMINATE review stops on its own budget (turns or tool calls, wall clock or cost, cancellation)
 * rather than a provider or network failure. Such a review's answers so far are genuine: they are judged by the
 * post-review gate and may carry forward, though the stopped review itself never authorizes a commit.
 */
export const REVIEW_BUDGET_STOPS = ["LIMIT_EXCEEDED", "BUDGET_EXHAUSTED", "CANCELLED"];
const obligationScope = (context) =>
  (context?.obligations ?? []).map((o) => ({ id: o.id, text: o.text, source: o.source ?? null, path: o.path ?? null }));
// Each obligation's status is unchanged, or moved to verified (by the previous attempt's own finished review).
// Any other transition means the context differs from the one that review saw.
const statusesMoveOnlyToVerified = (before, now) => (now?.obligations ?? []).every((o) => {
  const prior = (before?.obligations ?? []).find((p) => p.id === o.id);
  return prior && (o.status === prior.status || o.status === "independently_verified");
});
const sameChecks = (left, right) => {
  try {
    return equal(verificationChecks(left), verificationChecks(right));
  } catch {
    return false;
  }
};

/**
 * Why nothing carries from `previous` into an attempt with `args` on `source`, or null when it may.
 * `instanceId` is the current feature instance (undefined outside a Scaffold feature).
 */
export function carryForwardProblem(previous, args, source, instanceId) {
  if (!args?.previousAttempt) return "no previous attempt";
  let operations;
  try {
    operations = JSON.parse(args.input).operations;
  } catch {
    return "the executor input is not JSON";
  }
  if (!Array.isArray(operations) || operations.length) return "this attempt applies operations";
  if (!previous || previous.kind) return "the previous attempt is not an executed attempt";
  if ((previous.featureInstanceId ?? null) !== (instanceId ?? null)) return "the previous attempt belongs to another feature instance";
  if (!equal(previous.task, args.task)) return "the previous attempt is another task";
  if (!equal(previous.after, source)) return "the source differs from the previous attempt's after-tree";
  // The review boundary is what the previous review actually examined. Only a PASSED result is blocked when it
  // differs (REVIEW_SNAPSHOT_CHANGED), so a stopped or unassessed review may have answered about another tree.
  const seen = previous.reviewSnapshot;
  if (!seen || seen.bookkeepingVisible || seen.head !== previous.before?.head || seen.head !== previous.after?.head ||
      seen.tree !== previous.after?.tree || seen.digest !== previous.after?.digest)
    return "the previous review did not examine the previous attempt's after-tree";
  const before = previous.args?.deliveryContext, now = args.deliveryContext;
  if (!before || !now) return "no delivery context";
  if (!equal(requirementItems(before), requirementItems(now))) return "the requirement items or their bindings changed";
  if (!equal(obligationScope(before), obligationScope(now))) return "the obligations changed";
  if (!statusesMoveOnlyToVerified(before, now)) return "an obligation's status changed other than to verified";
  if (!equal(before.amendments ?? [], now.amendments ?? [])) return "the amendments changed";
  if (!sameChecks(previous.args, args)) return "the check definitions changed";
  const c = previous.result?.conductor;
  const review = c?.review;
  const answered = review?.reason === "REVIEW_COMPLETED" ||
    (review?.status === "INDETERMINATE" && REVIEW_BUDGET_STOPS.includes(review.reason));
  if (!review || !answered || !text(review.review_id))
    return "the previous review neither finished nor stopped on its budget";
  if (!authenticNormalized(c)) return "the previous Conductor result does not authenticate";
  return null;
}

/**
 * The verified assessments the previous attempt's review made for this task's required requirements, as
 * `{obligation_id, disposition: "verified", evidence, carried_from}` with canonical ids (a recognisable
 * non-canonical spelling resolves exactly as at the gate, and the spelling the review used is kept in
 * `assessed_as`), or [] when nothing may carry.
 */
export function carriedAssessments(previous, args, source, instanceId) {
  if (carryForwardProblem(previous, args, source, instanceId)) return [];
  const own = previous.result.conductor.review;
  // The previous attempt's own carried set counts too, so a second retry keeps what the first one carried, and
  // each assessment keeps citing the review that actually made it.
  const review = effectiveReview(own, previous.args);
  const items = requiredRequirements(args.deliveryContext);
  const { byId } = resolveRequirementAssessments(items, review, reservedAssessmentIds(args.deliveryContext));
  return items.flatMap((item) => {
    const resolved = byId.get(item.id);
    const a = resolved?.assessment;
    // The spelling the verifying review used, when it was not the canonical id (kept across chained retries).
    const assessedAs = resolved?.assessedAs ?? (text(a?.assessed_as) ? a.assessed_as : null);
    return a?.disposition === "verified" && text(a.evidence)
      ? [{ obligation_id: item.id, disposition: "verified", evidence: a.evidence,
          carried_from: text(a.carried_from) ? a.carried_from : own.review_id,
          ...(assessedAs === null ? {} : { assessed_as: assessedAs }) }]
      : [];
  });
}

/**
 * The review as the gate and requirement evidence see it: the current review's assessments, then each carried
 * assessment for an id the current review did not claim at all. The current review always wins, so a carried
 * `verified` never overrides what this review said, and nothing is ever upgraded. A claim counts even when the
 * gate cannot resolve it: any answer under a recognisable spelling of the id (two competing `R1` and `r1`
 * answers included) keeps the carried answer out. An exact answer to another required id, or to one of the other
 * obligations the review was asked (reservedAssessmentIds), is that item's own answer and never counts as a claim.
 */
export function effectiveReview(review, args) {
  const carried = args?.reviewCarried ?? [];
  if (!review || !carried.length) return review;
  const own = Array.isArray(review.obligation_assessments) ? review.obligation_assessments : [];
  const items = requiredRequirements(args.deliveryContext);
  const reserved = new Set(reservedAssessmentIds(args.deliveryContext));
  // Resolve against every required item, exactly as the gate does, so collisions are detected the same way.
  const { byId } = resolveRequirementAssessments(items, review, [...reserved]);
  const claims = (a, id) => {
    const answered = a?.obligation_id;
    if (answered === id) return true;
    if (reserved.has(answered) || items.some((i) => i.id === answered)) return false;
    const key = requirementMatchKey(answered);
    return key !== null && key === requirementMatchKey(id);
  };
  const assessedNow = (id) => byId.has(id) || own.some((a) => claims(a, id));
  return { ...review, obligation_assessments: [...own, ...carried.filter((a) => !assessedNow(a.obligation_id))] };
}

/**
 * The carried set of an attempt that resumes the previous attempt's review (`reviewResume`): exactly the set
 * that previous attempt carried, because the resumed conversation was asked only for the rest. Nothing the
 * resumed conversation verified since is added (it was not a finished answer when the checkpoint was saved),
 * and nothing carries unless the task and its requirement items are unchanged.
 */
export function resumedCarriedAssessments(previous, args) {
  const carried = previous?.args?.reviewCarried;
  if (!Array.isArray(carried) || !carried.length || previous.kind) return [];
  if (!equal(previous.task, args?.task)) return [];
  if (!equal(requirementItems(previous.args.deliveryContext), requirementItems(args?.deliveryContext))) return [];
  return carried;
}

/**
 * The review a result was decided on: its own, or, when a later precondition (a changed review snapshot or HEAD)
 * wrapped the reviewed result in `actualResult`, the review inside it, however deeply wrapped.
 */
export function reviewedConductorReview(result) {
  // Follow every wrapper; a result that wraps itself (a cycle) ends the walk instead of looping.
  for (let r = result, seen = new Set(); r && typeof r === "object" && !seen.has(r); r = r.actualResult) {
    if (r.conductor?.review) return r.conductor.review;
    seen.add(r);
  }
  return undefined;
}

/**
 * The id normalisations an attempt's receipt records: those of the review the result was decided on, including
 * the original spelling of any assessment carried forward into it (see requirementNormalisations).
 */
export function attemptNormalisations(args, result) {
  const review = reviewedConductorReview(result);
  return review ? requirementNormalisations(args?.deliveryContext, effectiveReview(review, args)) : [];
}
