// Pi command syntax, prompts and messages. Delivery owns progression.

const USAGE = "Usage: /implement-next [feature-id] [--max=N | --all]";

/** @returns {{featureId?: string, max: number, retryFrom?: string}} */
export function parseArgs(args, name = "implement-next") {
  let featureId, retryFrom;
  const full = name === "deliver";
  const usage = full ? "Usage: /deliver feature-id [--max=N | --all] [--retry-from=sha256:…]" : USAGE;
  let max = full ? 20 : 1;
  for (const word of String(args ?? "").trim().split(/\s+/).filter(Boolean)) {
    if (word === "--all") max = Infinity;
    else if (/^--max=\d+$/.test(word) && Number.isSafeInteger(Number(word.slice(6))) && Number(word.slice(6)) >= 1) max = Number(word.slice(6));
    else if (full && !retryFrom && /^--retry-from=sha256:[0-9a-f]{64}$/.test(word)) retryFrom = word.slice(13);
    else if (!word.startsWith("-") && featureId === undefined) featureId = word;
    else throw new Error(usage);
  }
  if (full && !featureId) throw new Error(usage);
  return { featureId, max, ...(retryFrom && { retryFrom }) };
}

/** The prompt a fresh session receives. Identity only: design and criteria live in Scaffold. */
export function taskPrompt({ featureId, taskId, designRef }) {
  return [
    // Pi splits the skill name at the first space, so the instruction must start on this line.
    "/skill:implement-task Implement exactly one Scaffold issue, then stop and report the outcome.",
    `featureId: ${featureId}`,
    `taskId: ${taskId}`,
    `task.designRef: ${designRef}`,
    "",
    "This is a fresh session. Recover the persisted issue design, criteria, baseline",
    "and any prior attempts through scaffold_tasks `issue` and `prepare_issue_handoff`;",
    "do not ask for design or execution approval. Do not select or start another issue.",
  ].join("\n");
}

/** @param {import('../../src/lib/delivery/contract.mjs').ExecutionOutcome} result */
export function describe(result) {
  const done = result.completed.length ? `Completed: ${result.completed.join(", ")}. ` : "";
  switch (result.kind) {
    case "complete": return done + `Delivery ${result.result.status} at ${result.result.head}.`;
    case "limit": return done + "Stopped at the requested limit.";
    case "failed": return done + `Delivery failed during ${result.stage}. ${result.message}`;
    case "blocked": return done + `Delivery blocked (${result.action.reason}).`;
    case "handoff": return done + `Next delivery action: ${result.action.kind}. Continue with /skill:feature-delivery.`;
    case "interrupted":
      if (result.reason === "retry" || result.reason === "design")
        return done + `Issue ${result.task.taskId} requires ${result.reason} review. Inspect ${result.recovery.reference}.`;
      if (result.reason === "stalled") return done + `Repeated action: ${result.action.kind}.`;
      if (result.reason === "cancelled") return done + "Session cancelled.";
      if (result.reason === "human") return done + (result.action.kind === "request-input"
        ? result.action.question : "Waiting for design approval.");
      return done + `Issue ${result.task.taskId} ended ${result.status}. Next action: ${result.action.kind}.`;
  }
}
