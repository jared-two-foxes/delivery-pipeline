// Pi owns command syntax and messages. Delivery owns assignments and prompts.
import { sessionFor } from '../../src/lib/delivery/sessions.mjs';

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

export function taskPrompt({ featureId, taskId, designRef }) {
  return sessionFor({
    featureId, action: { kind: 'implement-issue', taskId },
    task: { featureId, taskId, designRef },
  }).prompt;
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
