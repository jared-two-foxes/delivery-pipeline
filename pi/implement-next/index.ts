import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseDeliveryPolicy, runDeliverySessions, runImplementation } from "../../src/delivery.mjs";
import { reviewFeature } from "../../src/independent-review.mjs";
import { runReviewedDelivery } from "../../src/reviewed-delivery.mjs";
import { describe, parseArgs, sessionResult } from "./loop.mjs";

export default function (pi: ExtensionAPI) {
  const commands = {
    "implement-next": "Implement and commit the next eligible issue with checks",
    implement: "Implement a feature and run full checks without independent review",
    review: "Independently assess a checked feature and retain findings without editing source",
    delivery: "Implement, review and correct a feature until approved or stopped",
    deliver: "Alias for /delivery",
  };
  for (const [name, description] of Object.entries(commands)) {
    pi.registerCommand(name, {
      description,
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
          if (name === "review") {
            const assessment = await reviewFeature(ctx.cwd, options.featureId);
            current.ui.notify(JSON.stringify(assessment, null, 2), assessment.status === "approved" ? "info" : "warning");
            return;
          }
          const run = name === "implement" ? runDeliverySessions : runReviewedDelivery;
          const result = name !== "implement-next"
            ? await run(ctx.cwd, options.featureId, {
                policy: parseDeliveryPolicy(process.env.DELIVERY_POLICY),
                max: options.max, retryFrom: options.retryFrom, startSession, onMetrics,
              })
            : await runImplementation(ctx.cwd, {
                ...options, onMetrics, runTask: (_task: unknown, session: { prompt: string }) => startSession(session),
              });
          if ("assessment" in result && result.assessment)
            current.ui.notify(JSON.stringify(result.assessment), result.kind === "complete" ? "info" : "warning");
          current.ui.notify(describe(result), result.kind === "failed" ? "error" :
            result.kind === "interrupted" || result.kind === "blocked" ? "warning" : "info");
        } catch (error) {
          current.ui.notify(error instanceof Error ? error.message : String(error), "error");
        }
      },
    });
  }
}
