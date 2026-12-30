// Pi owns command syntax and messages. Delivery owns assignments and prompts.


const USAGE = "Usage: /implement-next [feature-id] [--max=N | --all] [--metrics]";

/** @returns {{featureId?: string, max: number, retryFrom?: string, metrics?:boolean}} */
export function parseArgs(args, name = "implement-next") {
  let featureId, retryFrom, metrics;
  const full = name !== "implement-next";
  if (name === "review" && !/^[^\s-]\S*$/.test(args.trim())) throw new Error("Usage: /review feature-id");
  const usage = full ? "Usage: /" + name + " feature-id [--max=N | --all] [--metrics] [--retry-from=sha256:…]" : USAGE;
  let max = full ? 20 : 1;
  for (const word of String(args ?? "").trim().split(/\s+/).filter(Boolean)) {
    if (word === "--metrics") metrics = true;
    else if (word === "--all") max = Infinity;
    else if (/^--max=\d+$/.test(word) && Number.isSafeInteger(Number(word.slice(6))) && Number(word.slice(6)) >= 1) max = Number(word.slice(6));
    else if (full && !retryFrom && /^--retry-from=sha256:[0-9a-f]{64}$/.test(word)) retryFrom = word.slice(13);
    else if (!word.startsWith("-") && featureId === undefined) featureId = word;
    else throw new Error(usage);
  }
  if (full && !featureId) throw new Error(usage);
  return { featureId, max, ...(metrics && { metrics }), ...(retryFrom && { retryFrom }) };
}

/** @param {import('../../src/lib/delivery/contract.mjs').ExecutionOutcome} result */
export function describe(result) {
  const done = result.completed.length ? `Completed: ${result.completed.join(", ")}. ` : "";
  switch (result.kind) {
    case "complete": return done + `Delivery ${result.result.status} at ${result.result.head}.`;
    case "limit": return done + "Stopped at the requested limit.";
    case "failed": return done + `Delivery failed during ${result.stage}. ${result.message}`;
    case "blocked": return done + (result.action.cause === "needs-design" ? "Design needed" : "Delivery blocked") + ` (${result.action.reason}).`;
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

// Read only the fresh child turn. Chat text cannot signal approval or success.
export function sessionResult(branch, usage) {
  let last;
  for (const entry of branch) {
    if (entry.type !== 'message' || entry.message.role !== 'assistant') continue;
    last = entry.message;
    usage.messages++;
    usage.calls += Array.isArray(last.content) ? last.content.filter(part => part.type === 'toolCall').length : 0;
    for (const field of ['input', 'output']) {
      const count = last.usage?.[field];
      if (Number.isSafeInteger(count) && count >= 0) usage[field] += count;
    }
  }
  if (last?.stopReason === 'aborted') return { kind: 'interrupted' };
  if (last?.stopReason === 'error' || last?.stopReason === 'length')
    return { kind: 'blocked', reason: 'Pi session ended with ' + last.stopReason };
  return { kind: 'returned' };
}
