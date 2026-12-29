// Choose a continuation only within the caller's existing limits. The normal
// receipt, current source and review-cli fingerprint checks still apply.
import { createHash } from "node:crypto";
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { lstat, readFile } from "node:fs/promises";
import { reviewCheckpointPath } from "./checkpoint.mjs";
import { DEFAULT_TASK_REVIEW_MODEL } from "./client.mjs";
import { reviewResumeIdentity, reviewRequirements } from "../verification/workflow.mjs";
import { reviewObligations } from "../verification/obligations.mjs";

export function currentIdentity(args) {
  return reviewResumeIdentity({ requirements: reviewRequirements(args),
    review: { schema: "review.request/v2", obligations: reviewObligations(args) } });
}

export async function automaticResume(args, previous) {
  const prior = previous.args;
  const review = previous.result?.conductor?.review;
  const directory = previous.request?.output_directory ?? previous.workflow?.request?.output_directory;
  if (args.reviewResume !== undefined || args.reviewProbe || previous.kind ||
      !prior?.reviewCheckpoint || typeof directory !== "string" || !path.isAbsolute(directory) ||
      review?.status !== "INDETERMINATE" || !["LIMIT_EXCEEDED", "BUDGET_EXHAUSTED"].includes(review.reason) ||
      args.contextUpdates?.length || (args.checks && !equal(args.checks, prior.checks)) ||
      (args.reviewModel !== undefined && args.reviewModel !== (prior.reviewModel ?? DEFAULT_TASK_REVIEW_MODEL)))
    return false;
  const seen = previous.reviewSnapshot;
  if (!seen || seen.bookkeepingVisible || seen.head !== previous.before?.head ||
      !["head", "tree", "digest"].every(k => seen[k] && seen[k] === previous.after?.[k])) return false;
  try {
    if (JSON.parse(args.input).operations?.length !== 0) return false;
    const file = reviewCheckpointPath(directory);
    if (!(await lstat(file)).isFile()) return false;
    const bytes = await readFile(file);
    if (createHash("sha256").update(bytes).digest("hex") !== previous.reviewCheckpointDigest) return false;
    const cp = JSON.parse(bytes);
    const stop = review.reason === "LIMIT_EXCEEDED" ? "kernel.session_limit_exceeded" : "kernel.session_budget_exhausted";
    const p = cp.progress;
    if (cp.version !== 1 || cp.stopped_by !== stop || cp.events.at(-1)?.event_type !== stop ||
        !cp.history?.length || cp.fingerprint_parts?.resume_identity !== currentIdentity(prior) ||
        ![p.turns, p.tool_calls, p.distinct_tool_calls, p.completion_attempts].every(n => Number.isSafeInteger(n) && n >= 0) ||
        p.turns !== cp.turn || p.tool_calls !== cp.tool_call_count || p.completion_attempts !== cp.completion_attempt_count ||
        !p.distinct_tool_calls || p.distinct_tool_calls > p.tool_calls) return false;
    // Require successful inspection since the last resume, not just model narration.
    const recent = cp.events.slice(cp.events.findLastIndex(e => e.event_type === "kernel.session_resumed") + 1);
    if (!recent.some(e => e.event_type === "kernel.tool_completed" &&
        JSON.parse(e.details).status === "Succeeded")) return false;
    const next = { ...prior, ...args };
    if (p.turns >= (next.reviewMaxTurns ?? 20) || p.tool_calls >= (next.reviewMaxToolCalls ?? 120) ||
        p.completion_attempts >= (next.reviewMaxCompletionAttempts ?? 3)) return false;
    if (next.reviewMaxCostUsd != null && !(Number.isFinite(cp.usage?.estimated_cost_usd) &&
        cp.usage.estimated_cost_usd < next.reviewMaxCostUsd)) return false;
    const reason = cp.events.at(-1).details ?? "";
    if (review.reason === "LIMIT_EXCEEDED")
      return /^exceeded max (turns|tool calls) /.test(reason);
    if (reason.includes("max_cost_usd")) return next.reviewMaxCostUsd > prior.reviewMaxCostUsd;
    return (next.reviewWallClockBudgetSecs ?? 180) > (prior.reviewWallClockBudgetSecs ?? 180);
  } catch {
    return false;
  }
}
