import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseDeliveryPolicy, runDeliverySessions, runImplementation } from "../../src/delivery.mjs";
import { describe, parseArgs, sessionResult } from "./loop.mjs";

export default function (pi: ExtensionAPI) {
  for (const name of ["implement-next", "deliver"]) {
    pi.registerCommand(name, {
      description: name === "deliver"
        ? "Run delivery sessions for a feature until a stop or limit (/deliver feature-id [--max=N | --all] [--metrics])"
        : "Implement the next eligible Scaffold issue in a fresh session (--max=N or --all to continue)",
      handler: async (args, ctx) => {
        // Session replacement invalidates the previous context.
        let current = ctx;
        const usage = { calls: 0, input: 0, output: 0, messages: 0 };
        const startSession = async ({ prompt }: { prompt: string }) => {
          const result = await current.newSession({
            parentSession: current.sessionManager?.getSessionFile?.(),
            withSession: async (child) => {
              current = child;
              await child.sendUserMessage(prompt, { expandPromptTemplates: true });
              await child.waitForIdle();
            },
          });
          if (result?.cancelled) return { kind: "interrupted" as const };
          return sessionResult(current.sessionManager?.getBranch?.() ?? [], usage);
        };
        try {
          const options = parseArgs(args, name);
          const onMetrics = options.metrics ? (report: object) => {
            current.ui.notify(JSON.stringify({ ...report, pi: usage.messages ? usage : null }), "info");
          } : undefined;
          const result = name === "deliver"
            ? await runDeliverySessions(ctx.cwd, options.featureId, {
                policy: parseDeliveryPolicy(process.env.DELIVERY_POLICY),
                max: options.max, retryFrom: options.retryFrom, startSession, onMetrics,
              })
            : await runImplementation(ctx.cwd, {
                ...options, onMetrics, runTask: (_task: unknown, session: { prompt: string }) => startSession(session),
              });
          current.ui.notify(describe(result), result.kind === "failed" ? "error" :
            result.kind === "interrupted" || result.kind === "blocked" ? "warning" : "info");
        } catch (error) {
          current.ui.notify(error instanceof Error ? error.message : String(error), "error");
        }
      },
    });
  }
}
