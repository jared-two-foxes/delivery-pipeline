import { unverifiedObligations } from "./obligations.mjs";
import {
  requiredRequirements,
  unverifiedRequirements,
  describeUnverifiedRequirements,
  resolveRequirementAssessments,
  reservedAssessmentIds,
  unverifiedFeatureItems,
} from "./requirements.mjs";
import { verificationChecks } from "./checks.mjs";
import { authenticNormalized } from "./workflow.mjs";
import { effectiveReview, REVIEW_BUDGET_STOPS } from "./carry-forward.mjs";

// The first unmet precondition of a verified result, as text a person can act on, or null when none is unmet.
// Structural success is necessary, never proof that meaningful tests ran. Pi
// must also inspect check output and the independently produced review content.
// With `noDelta` (the task changed nothing relative to its base) open obligations are not required to be
// verified by this task-level review: they stay open on the task, so final feature validation still must
// verify every one of them before anything passes.
export function verificationFailure(result, args, options) {
  return verificationOutcome(result, args, options)?.message ?? null;
}

// The review settings that govern each budget stop (retry-policy's `resource` stops): a retry must raise one of
// them or stay RESOURCE_PAUSED.
const EXHAUSTED_BUDGET = {
  LIMIT_EXCEEDED: "reviewMaxTurns or reviewMaxToolCalls",
  BUDGET_EXHAUSTED: "reviewWallClockBudgetSecs or reviewMaxCostUsd (wall clock or cost)",
  // A cancelled review pauses like any resource stop: any revised review budget setting releases it.
  CANCELLED: "review budget setting (for example reviewWallClockBudgetSecs or workflowTimeoutMs)",
};

// The longest reviewer reason quoted in a REQUIREMENT_UNRESOLVED message.
const QUOTED_EVIDENCE_LIMIT = 500;
const quote = (text) => {
  const t = String(text ?? "").trim();
  return '"' + (t.length > QUOTED_EVIDENCE_LIMIT ? t.slice(0, QUOTED_EVIDENCE_LIMIT) + "…" : t) + '"';
};

/**
 * The requirement-specific block a task review leaves, or null. Only required `requirement:` ids count, and
 * assessments carried forward into a verification-only retry count as the retry's own (see carry-forward.mjs):
 * - REQUIREMENTS_UNASSESSED: an APPROVED review (after id resolution) or an INDETERMINATE review left these ids
 *   without an assessment. Nothing in the source is wrong; a verification-only retry answers them.
 * - REQUIREMENT_UNRESOLVED: the review assessed one of them `unresolved` or `not_applicable`; the message
 *   quotes the reviewer's own reason. When others are also unassessed, this reason wins (a verification-only
 *   retry cannot settle it), and the message and `unassessed` still name them.
 * An INDETERMINATE review that stopped on a budget (REVIEW_BUDGET_STOPS) is judged on the answers it did give: every
 * required id it did not verify is named, whether or not `unanswered_obligations` lists it, and the budget to raise
 * is named too. Any other stop (a provider or network failure) names only the ids its `unanswered_obligations` lists,
 * and otherwise keeps its own classification.
 * Returns `{reason, ids, unresolved, unassessed, message}`: `ids` is every affected canonical `requirement:<id>`,
 * `unresolved` and `unassessed` split them by kind.
 */
export function requirementBlock(review, args) {
  const items = requiredRequirements(args?.deliveryContext);
  if (!items.length || !review) return null;
  review = effectiveReview(review, args);
  const reserved = reservedAssessmentIds(args?.deliveryContext);
  if (review.status === "INDETERMINATE") {
    const unanswered = new Set(Array.isArray(review.unanswered_obligations) ? review.unanswered_obligations : []);
    const budgetStop = REVIEW_BUDGET_STOPS.includes(review.reason);
    const open = budgetStop ? unverifiedRequirements(items, review, reserved) : [];
    const negative = open.filter((r) => r.assessed === "unresolved" || r.assessed === "not_applicable");
    const unresolved = negative.map((r) => r.id);
    const unassessed = items.map((i) => i.id)
      .filter((id) => !unresolved.includes(id) && (unanswered.has(id) || open.some((r) => r.id === id)));
    const ids = items.map((i) => i.id).filter((id) => unresolved.includes(id) || unassessed.includes(id));
    if (!ids.length) return null;
    const stopped = " before the independent review stopped (" + review.reason + ")";
    const budget = EXHAUSTED_BUDGET[review.reason] ? ", with a raised " + EXHAUSTED_BUDGET[review.reason] : "";
    if (!unresolved.length) return {
      reason: "REQUIREMENTS_UNASSESSED",
      ids,
      unresolved: [],
      unassessed,
      message: ids.length + " required requirement(s) not assessed" + stopped + ": " + ids.join(", ") +
        ". The source is unchanged by this; a verification-only retry asks for them again" + budget,
    };
    const { byId } = resolveRequirementAssessments(items, review, reserved);
    return {
      reason: "REQUIREMENT_UNRESOLVED",
      ids,
      unresolved,
      unassessed,
      message: negative.length + " required requirement(s) assessed as not met" + stopped + ": " +
        negative.map((r) => r.id + " [" + r.assessed + "]: " + quote(byId.get(r.id)?.assessment?.evidence)).join("; ") +
        (unassessed.length ? ". Also not assessed: " + unassessed.join(", ") + "; a later review asks for them again" + budget : ""),
    };
  }
  if (review.status !== "APPROVED") return null;
  const open = unverifiedRequirements(items, review, reserved);
  if (!open.length) return null;
  const legitimate = open.filter((r) => r.assessed === "unresolved" || r.assessed === "not_applicable");
  const unassessed = open.filter((r) => !legitimate.includes(r)).map((r) => r.id);
  const ids = open.map((r) => r.id);
  if (!legitimate.length)
    return { reason: "REQUIREMENTS_UNASSESSED", ids, unresolved: [], unassessed, message: describeUnverifiedRequirements(open) };
  const { byId } = resolveRequirementAssessments(items, review, reserved);
  return {
    reason: "REQUIREMENT_UNRESOLVED",
    ids,
    unresolved: legitimate.map((r) => r.id),
    unassessed,
    message: describeUnverifiedRequirements(open) + ". The reviewer's reasons: " +
      legitimate.map((r) => r.id + " [" + r.assessed + "]: " + quote(byId.get(r.id)?.assessment?.evidence)).join("; ") +
      (unassessed.length ? ". Also not assessed: " + unassessed.join(", ") : ""),
  };
}

/**
 * verificationFailure as a structured outcome: `{reason, ids, message}` (plus requirementBlock's `unresolved` and
 * `unassessed`), or null when nothing is unmet. `reason`
 * is a requirementBlock reason when the unmet precondition is a required requirement, otherwise null (the caller
 * keeps its own generic code).
 */
export function verificationOutcome(result, args, { noDelta = false } = {}) {
  const generic = (message) => ({ reason: null, ids: [], message });
  let checks;
  try {
    checks = verificationChecks(args);
  } catch (error) {
    return generic("verification checks are invalid: " + error.message);
  }
  const c = result?.conductor;
  if (result?.status !== "PASSED") return generic("result status is " + result?.status + ", not PASSED");
  if (c?.schema !== "pi.conductor-result/v1") return generic("no pi.conductor-result/v1 in the result");
  if (!authenticNormalized(c))
    return generic("the retained Conductor result does not re-derive from its own request, receipts and tool outputs");
  if (c.status !== "PASSED") return generic("Conductor status is " + c.status + ", not PASSED");
  if (c.phase !== (args.checksOnly ? "verification" : "review")) return generic("Conductor stopped in phase " + c.phase + ", before review");
  if (c.error) return generic("Conductor reported an error: " + JSON.stringify(c.error).slice(0, 300));
  if (c.execution?.success !== true) return generic("Executor did not report success");
  if (!Array.isArray(c.checks) || c.checks.length !== checks.length)
    return generic("the receipt has " + (c.checks?.length ?? 0) + " check results but the verification plan has " +
      checks.length + " (" + checks.map((k) => k.name).join(", ") + ")");
  for (const [index, check] of checks.entries()) {
    const got = c.checks[index];
    if (got?.name !== check.name)
      return generic("check " + index + " is " + got?.name + " in the receipt but " + check.name + " in the plan");
    if (got.status !== "PASSED") return generic('check "' + check.name + '" status is ' + got.status);
    if (!check.successCondition && got.exit_code !== 0)
      return generic('check "' + check.name + '" exited ' + got.exit_code);
  }
  if (args.checksOnly) return c.review === null && checks.length ? null : generic("Invalid checks-only evidence");
  if (c.review?.status !== "APPROVED") return generic("review status is " + c.review?.status + ", not APPROVED");
  // Canonical requirements this task contributes to or verifies need an explicit verified assessment in
  // THIS review, even without a source delta: the evidence Scaffold records cites this passing attempt. On a
  // verification-only retry an assessment carried forward from the previous review of the same tree and context
  // counts too (see carry-forward.mjs); the current review's own assessment of an id always wins.
  const review = effectiveReview(c.review, args);
  const block = requirementBlock(review, args);
  if (block) return block;
  // Feature objective/constraint items this task owns (SA-702) need a verified assessment even without a source
  // delta: a parent or root checkpoint is the integrated verification of what it owns. Inherited and deferred
  // items are never required here.
  const feature = unverifiedFeatureItems(args?.deliveryContext, review);
  if (feature.length)
    return generic(feature.length + " owned feature objective/constraint obligation(s) not verified by this review " +
      "(each needs a `verified` assessment with evidence): " + feature.map((o) => o.id + " [" + o.assessed + "]").join(", "));
  if (!noDelta) {
    const open = unverifiedObligations(args ?? {}, review, { deferNotApplicable: true });
    if (open.length)
      return generic(open.length + " open obligation(s) not resolved by this review (a `verified` assessment with evidence, " +
        "a `not_applicable` one with evidence that defers it to feature validation, or an approved amendment " +
        "naming the id): " +
        open.map((o) => o.id + " [" + o.assessed + "]").join(", "));
  }
  return null;
}

export function verifiedResult(result, args, options) {
  return verificationFailure(result, args, options) === null;
}
