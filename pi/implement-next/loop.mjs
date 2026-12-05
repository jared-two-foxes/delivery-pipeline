// Pure control flow for /implement-next. No Pi, Git or Scaffold imports: the
// extension injects them so the loop can be tested without a running agent.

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

/**
 * Run eligible issues one per fresh session until `max`, no eligible issue, or an
 * issue that does not end `completed`. Outcomes are read from Scaffold, never from
 * the child session's prose.
 *
 * @param {object} deps
 * @param {() => Promise<null | {featureId: string, taskId: string, designRef: string}>} deps.selectNext
 * @param {(task: object) => Promise<{sessionFile?: string} | void>} deps.runTask  runs the child session to idle
 * @param {(task: object) => Promise<string>} deps.statusOf  Scaffold status of the task after the run
 * @param {number} deps.max
 */
export async function implementNext({ selectNext, runTask, statusOf, max }) {
  const completed = [];
  while (completed.length < max) {
    const task = await selectNext();
    if (!task) return { stopped: "no-eligible-issue", completed };
    const run = await runTask(task);
    const status = await statusOf(task);
    if (status !== "completed") {
      return { stopped: "not-completed", task, status, completed, sessionFile: run?.sessionFile };
    }
    completed.push(task.taskId);
  }
  return { stopped: "max-reached", completed };
}

/**
 * The record a headless caller (a daemon polling the queue) reads when a run stopped
 * short. The child went idle with its issue not completed. A model that stops to ask
 * the user a question looks exactly like this, so the question is in `sessionFile`,
 * not in Scaffold. Returns null when there is nothing for the caller to act on.
 */
export function stopRecord(result, { now = new Date() } = {}) {
  if (result.stopped !== "not-completed") return null;
  return {
    stopped: result.stopped,
    featureId: result.task.featureId,
    taskId: result.task.taskId,
    status: result.status,
    completed: result.completed,
    sessionFile: result.sessionFile ?? null,
    stoppedAt: now.toISOString(),
    awaiting: "The session went idle without completing the issue. It may be waiting for a reply " +
      "to a question; read the last assistant message in sessionFile.",
  };
}

export function describe(result) {
  const done = result.completed.length ? `Completed: ${result.completed.join(", ")}. ` : "";
  switch (result.stopped) {
    case "max-reached":
      return done + "Stopped at the requested limit.";
    case "no-eligible-issue":
      return done + "No eligible issue. This is not proof the feature is complete: " +
        "run /skill:feature-delivery to check phase and run run_feature_checks.";
    default: {
      const transcript = result.sessionFile
        ? ` The session may be waiting for your reply; its transcript is ${result.sessionFile}.`
        : " The session may be waiting for your reply.";
      return done + `Issue ${result.task.taskId} ended ${result.status}, not completed.` + transcript + " " +
        "Answer in that session, or inspect the issue with scaffold_tasks `issue` / inspect_issue_attempt " +
        "or resume with /skill:feature-delivery.";
    }
  }
}
