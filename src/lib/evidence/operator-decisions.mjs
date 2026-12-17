// Acknowledgement is a read-only observation. It grants no design, amendment,
// checkpoint or publication authority. Only inspect current Scaffold bindings.
import { readEvidence } from "./store.mjs";

export async function retainedDecisions(repository, feature, binding, references, read = readEvidence) {
  const retained = new Set();
  if (!feature || feature.id !== binding.ticket || feature.branch !== binding.branch ||
      feature.base !== binding.baseline || feature.workflow?.phase !== "implement") return [];
  const pending = new Set(references.filter(ref => /^[0-9a-f]{32}$/.test(ref)));
  function inspect(text) {
    if (typeof text !== "string") return;
    for (const match of text.matchAll(/^[ \t]*\[decision:([0-9a-f]{32})\][ \t]+([^\r\n]+)/gm)) {
      if (pending.has(match[1]) && match[2].replace(/\[decision:[^\]]*\]/g, "").trim()) retained.add(match[1]);
    }
  }
  for (const task of Object.values(feature.tasks ?? {})) {
    inspect(task.designs?.at(-1)?.summary);
    if (retained.size === pending.size) break;
    const latest = task.attempts?.at(-1);
    if (!latest?.receipt) continue;
    const record = await read(repository, latest.receipt, { featureId: feature.id });
    const context = record.args?.deliveryContext;
    if (!feature.design_ref || !task.id || record.task?.featureId !== feature.id || record.task.taskId !== task.id ||
        record.task.designRef !== feature.design_ref || !record.result?.status ||
        record.result.stage === "STARTED" || record.result.status !== latest.status ||
        context?.schema !== "pi.delivery-context/v1") continue;
    // Context is cumulative, including on failed checks and incomplete reviews.
    inspect(context.original);
    for (const update of context.updates ?? []) {
      if (["add_obligation", "correct_assumption", "annotate", "revise_design"].includes(update.kind))
        inspect(update.text);
    }
  }
  return [...retained];
}
