// Review CLI request, invocation and result contract shared by both entry points.
const requireValue = (ok, message) => {
  if (!ok) throw new Error(message);
};

export function reviewRequest(repository, baseRef, headRef, requirementsPath) {
  return { schema: "review.request/v1", repository_path: repository,
    base_ref: baseRef, head_ref: headRef, requirements: requirementsPath };
}

export const REVIEW_REQUEST_V2 = "review.request/v2";

/**
 * `review.request/v2`: `context` is inline review background (never a path) and `obligations` are the
 * questions the review must answer, one `obligation_assessments` entry per id. review-cli's completion gate
 * rejects a missing, unknown or duplicate id inside the review, so an approval can no longer omit one.
 */
export function reviewRequestV2(repository, baseRef, headRef, context, obligations) {
  requireValue(typeof context === "string" && context.trim() && !context.includes("\0"),
    "Review context must be nonempty text");
  requireValue(
    Array.isArray(obligations) &&
      obligations.every((o) => o && typeof o.id === "string" && o.id.trim() && !o.id.includes("\0") &&
        typeof o.question === "string" && o.question.trim() && !o.question.includes("\0")) &&
      new Set(obligations.map((o) => o.id)).size === obligations.length,
    "Review obligations need unique nonempty ids and nonempty questions",
  );
  return { schema: REVIEW_REQUEST_V2, repository_path: repository, base_ref: baseRef, head_ref: headRef,
    context, obligations: obligations.map(({ id, question }) => ({ id, question })) };
}

export function reviewExecutable() {
  return process.env.REVIEW_CLI_BIN ?? "review-cli";
}

export function reviewStep(requestPath, request, requirements, settings, {
  program = reviewExecutable(), prefixArgs = [], ledgerPath, checkpointPath, resumeFrom, resumeIdentity,
} = {}) {
  const { model, budget, turns, limits } = settings;
  const wallClock = ["--wall-clock-budget-secs", String(budget)];
  const maxTurns = ["--max-turns", String(turns)];
  return {
    program,
    args: [...prefixArgs, "run", "--request", requestPath, "--format", "json", "--model", model,
      ...wallClock, ...maxTurns, ...(ledgerPath === undefined ? [] : ["--ledger", ledgerPath]),
      ...(checkpointPath === undefined ? [] : ["--checkpoint", checkpointPath]),
      ...(resumeFrom === undefined ? [] : ["--resume-from", resumeFrom]),
      ...(resumeIdentity === undefined ? [] : ["--resume-identity", resumeIdentity]),
      ...limits],
    // A v1 request names a requirements file; a v2 request carries its context inline.
    files: [[requestPath, JSON.stringify(request)],
      ...(request.requirements === undefined ? [] : [[request.requirements, requirements]])],
  };
}

// Per-task review judges one issue's diff against its own criteria, so it uses a
// cheaper model than the whole-feature gate (see REVIEW_MODEL / feature.mjs).
export const DEFAULT_TASK_REVIEW_MODEL = "opencode/gpt-6-luna";

export const MAX_ESCALATION_MODELS = 5;
export function validateEscalationModels(value) {
  if (value == null) return;
  requireValue(
    Array.isArray(value) && value.length <= MAX_ESCALATION_MODELS &&
      value.every(m => typeof m === "string" && m.trim() && !m.includes("\0") && m.length <= 512),
    "reviewEscalationModels must be at most " + MAX_ESCALATION_MODELS + " nonempty model names",
  );
}

export function deliveryReviewSettings(args) {
  const model = args.reviewModel ?? DEFAULT_TASK_REVIEW_MODEL;
  requireValue(
    typeof model === "string" &&
      model.trim() &&
      !model.includes("\0") &&
      model.length <= 512,
    "Invalid review model",
  );
  validateEscalationModels(args.reviewEscalationModels);
  for (const field of [
    "reviewWallClockBudgetSecs",
    "reviewMaxTurns",
    "reviewMaxToolCalls",
    "reviewMaxRepeatedActions",
    "reviewMaxCompletionAttempts",
  ]) {
    requireValue(
      args[field] == null ||
        (Number.isSafeInteger(args[field]) && args[field] > 0),
      "Invalid " + field,
    );
  }
  requireValue(
    args.reviewMaxCostUsd == null ||
      (typeof args.reviewMaxCostUsd === "number" &&
        Number.isFinite(args.reviewMaxCostUsd) &&
        args.reviewMaxCostUsd >= 0),
    "Invalid reviewMaxCostUsd",
  );
  requireValue(
    args.reviewCheckpoint == null || typeof args.reviewCheckpoint === "boolean",
    "Invalid reviewCheckpoint",
  );
  requireValue(
    args.reviewResumeFrom == null ||
      (typeof args.reviewResumeFrom === "string" && args.reviewResumeFrom.trim() &&
        !args.reviewResumeFrom.includes("\0") && args.reviewCheckpoint === true),
    "Invalid reviewResumeFrom",
  );
  const limits = [];
  for (const [field, flag] of [
    ["reviewMaxCostUsd", "--max-cost-usd"],
    ["reviewMaxToolCalls", "--max-tool-calls"],
    ["reviewMaxRepeatedActions", "--max-repeated-actions"],
    ["reviewMaxCompletionAttempts", "--max-completion-attempts"],
  ])
    if (args[field] != null) limits.push(flag, String(args[field]));
  return {
    model, budget: args.reviewWallClockBudgetSecs ?? 180, turns: args.reviewMaxTurns ?? 20, limits,
    // Attempts retained before checkpoints existed have neither flag, so their commands still reconstruct.
    checkpoint: args.reviewCheckpoint === true,
    ...(args.reviewResumeFrom ? { resumeFrom: args.reviewResumeFrom } : {}),
  };
}

export function validateReviewResult(value, code) {
  const expected = { APPROVED: 0, CHANGES_REQUESTED: 1, INDETERMINATE: 3 };
  requireValue(
    value?.schema === "review.result/v1" &&
      Object.hasOwn(expected, value.status) &&
      expected[value.status] === code &&
      Array.isArray(value.findings) &&
      typeof value.reason === "string" &&
      value.reason.trim() &&
      typeof value.review_id === "string" &&
      value.review_id.trim() &&
      typeof value.completed_at === "string" &&
      value.completed_at.trim(),
    "Review schema/status/exit code mismatch",
  );
  requireValue(
    value.status === "INDETERMINATE" || value.reason === "REVIEW_COMPLETED",
    "Review did not complete",
  );
  for (const finding of value.findings)
    requireValue(
      finding &&
        typeof finding.blocking === "boolean" &&
        typeof finding.message === "string" &&
        finding.message.trim() &&
        ["high", "medium", "low"].includes(finding.severity) &&
        (finding.path == null || typeof finding.path === "string") &&
        (finding.line == null ||
          (Number.isInteger(finding.line) && finding.line >= 0)) &&
        (finding.recommendation == null ||
          typeof finding.recommendation === "string"),
      "Invalid Review finding",
    );
  if (value.obligation_assessments !== undefined) {
    const assessments = value.obligation_assessments;
    requireValue(
      Array.isArray(assessments) &&
        new Set(assessments.map((a) => a.obligation_id)).size ===
          assessments.length &&
        assessments.every(
          (a) =>
            a &&
            typeof a.obligation_id === "string" &&
            a.obligation_id.trim() &&
            ["verified", "unresolved", "not_applicable"].includes(
              a.disposition,
            ) &&
            typeof a.evidence === "string" &&
            a.evidence.trim(),
        ),
      "Invalid independent obligation assessments",
    );
  }
  // review.request/v2: an INDETERMINATE review names the obligations it never answered.
  if (value.unanswered_obligations !== undefined)
    requireValue(
      Array.isArray(value.unanswered_obligations) &&
        value.unanswered_obligations.every((id) => typeof id === "string" && id.trim()) &&
        new Set(value.unanswered_obligations).size === value.unanswered_obligations.length,
      "Invalid unanswered obligations",
    );
  const blocking = value.findings.some((f) => f.blocking);
  requireValue(
    value.status === "INDETERMINATE" ||
      (value.status === "APPROVED" ? !blocking : blocking),
    "Review verdict contradicts findings",
  );
  return value;
}
