/**
 * /implement-next: run eligible Scaffold issues, one per fresh session, so each
 * task starts with minimal context. Session replacement is only possible from a
 * command handler (not a tool or skill), hence a command.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { runImplementation } from "../../src/delivery.mjs";
import { describe, parseArgs, taskPrompt } from "./loop.mjs";

export default function (pi: ExtensionAPI) {
  pi.registerCommand("implement-next", {
    description: "Implement the next eligible Scaffold issue in a fresh session (--max=N or --all to continue)",
    handler: async (args, ctx) => {
      // After newSession the original ctx is stale; always use the latest one.
      let current: any = ctx;
      try {
        const result = await runImplementation(ctx.cwd, {
          ...parseArgs(args),
          runTask: async (task: any) => {
            const r = await current.newSession({
              parentSession: current.sessionManager?.getSessionFile?.(),
              withSession: async (child: any) => {
                current = child;
                child.ui.notify(`implement-next: ${task.taskId} in a fresh session`, "info");
                await child.sendUserMessage(taskPrompt(task), { expandPromptTemplates: true });
                await child.waitForIdle();
              },
            });
            return { cancelled: Boolean(r?.cancelled) };
          },
        });
        current.ui.notify(describe(result), result.kind === "failed" ? "error" :
          result.kind === "interrupted" || result.kind === "blocked" ? "warning" : "info");
      } catch (error) {
        current.ui.notify(error instanceof Error ? error.message : String(error), "error");
      }
    },
  });
}
