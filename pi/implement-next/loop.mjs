// Pi command syntax, prompts and messages. Delivery owns progression.

const USAGE = "Usage: /implement-next [feature-id] [--max=N | --all]";

/** @returns {{featureId?: string, max: number}} */
export function parseArgs(args) {
  let featureId;
  let max = 1;
  for (const word of String(args ?? "").trim().split(/\s+/).filter(Boolean)) {
    if (word === "--all") max = Infinity;
    else if (/^--max=\d+$/.test(word) && Number(word.slice(6)) >= 1) max = Number(word.slice(6));
    else if (!word.startsWith("-") && featureId === undefined) featureId = word;
    else throw new Error(USAGE);
  }
  return { featureId, max };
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

export function describe(result) {
  const done = result.completed.length ? `Completed: ${result.completed.join(", ")}. ` : "";
  switch (result.stopped) {
    case "max-reached":
      return done + "Stopped at the requested limit.";
    case "next-action":
      return done + "Next delivery action: " + result.action.kind + (result.action.reason ? " (" + result.action.reason + ")" : "") + ". Continue with /skill:feature-delivery.";
    default:
      return done + `Issue ${result.task.taskId} ended ${result.status}, not completed. ` +
        "Inspect it with scaffold_tasks `issue` / inspect_issue_attempt in this session " +
        "or resume with /skill:feature-delivery.";
  }
}
