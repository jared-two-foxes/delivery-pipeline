// Model escalation across execute_and_review attempts. Within one attempt the review is a fixed,
// hash-guarded Conductor command, so escalation happens between attempts: a continuation that follows
// a review which stopped without a verdict steps to the next model in the caller's chain, and the
// chosen model is retained as `reviewModel` so the attempt reconstructs and authenticates as usual.
import { DEFAULT_TASK_REVIEW_MODEL } from "./client.mjs";
export { MAX_ESCALATION_MODELS, validateEscalationModels } from "./client.mjs";

// Stops where a stronger model could plausibly finish the work. Authentication, network, provider,
// rate-limit, missing-engine and cancellation stops are environmental: another model cannot fix them.
const ESCALATABLE_REASONS = new Set(["LIMIT_EXCEEDED", "BUDGET_EXHAUSTED", "SESSION_STALLED", "MODEL_FAILURE"]);

export function canEscalate(review, costLimit) {
  return review?.status === "INDETERMINATE" && ESCALATABLE_REASONS.has(review.reason) &&
    !(review.reason === "BUDGET_EXHAUSTED" && costLimit != null);
}

// The review of a finished attempt, wherever the receipt retained it.
const reviewOf = result => (result?.conductor ?? result?.actualResult?.conductor)?.review;

export function reviewStoppedIncomplete(result) {
  const review = reviewOf(result);
  return canEscalate(review);
}

/**
 * The review model for a continuation. `explicit` callers (a reviewModel they supplied, or
 * reviewResume, which continues the previous model's conversation) are never overridden.
 * Returns { model, escalated }.
 */
export function continuationReviewModel({ args, previousArgs, previousResult }) {
  const current = previousArgs.reviewModel ?? DEFAULT_TASK_REVIEW_MODEL;
  if (args.reviewModel !== undefined) return { model: args.reviewModel, escalated: false };
  if (args.reviewResume === true || !canEscalate(reviewOf(previousResult), previousArgs.reviewMaxCostUsd))
    return { model: previousArgs.reviewModel, escalated: false };
  const chain = args.reviewEscalationModels ?? previousArgs.reviewEscalationModels ?? [];
  const unique = [...new Set(chain)];
  const next = unique[unique.indexOf(current) + 1];
  return next === undefined
    ? { model: previousArgs.reviewModel, escalated: false }
    : { model: next, escalated: true, from: current };
}
