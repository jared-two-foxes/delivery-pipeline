// Feature-constraint ownership at design time (SA-702). Scaffold stores feature constraints as plain strings,
// so the scaffold_tasks tool keeps which issue owns each one: add/decompose take an optional per-task
// `feature_ownership` link list, validated here and written as the canonical block at the end of the task's
// context (Scaffold's immutable definition stays the only store), and design-finish is refused before Scaffold
// runs while any feature constraint has no owning leaf contributor or ordered verifier.
import { scaffoldTasks } from "./adapter.mjs";
import {
  OWNERSHIP_MARKER, encodeOwnership, ownershipGraph, parseOwnership, validateLinks,
} from "../../lib/verification/feature-ownership.mjs";

const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const designMutations = new Set(["init", "add", "decompose", "design-record", "design-reopen", "design-revise"]);

/**
 * Ownership coverage of a Scaffold feature (`list` data): `{complete, problems, unmapped: [{id, text, missing}],
 * items: [{id, kind, text}]}`. `items` is the full catalog of the feature objective and constraint ids, so a caller
 * has them for the first decompose, when a childless root still owns everything and nothing is unmapped.
 * A decomposed feature whose issues declare no links at all has every constraint unmapped; a childless root
 * owns everything, as it does for requirements.
 */
export function ownershipCoverage(feature) {
  const tasks = Object.values(feature.tasks ?? {});
  const graph = ownershipGraph(feature, tasks);
  const constraints = graph.items.filter((i) => i.kind === "constraint");
  const decomposed = tasks.some((t) => t.parent_id === graph.root);
  const unowned = graph.legacy && decomposed;
  const unmapped = constraints.flatMap((i) => {
    const missing = unowned ? ["contribute", "verify"]
      : [...(i.contributors.length ? [] : ["contribute"]), ...(i.verifiers.length ? [] : ["verify"])];
    return missing.length ? [{ id: i.id, text: i.text, missing }] : [];
  });
  const problems = unowned
    ? constraints.flatMap((i) => [i.id + " missing contributor", i.id + " missing verifier"]).sort()
    : graph.problems;
  const items = graph.items.map(({ id, kind, text }) => ({ id, kind, text }));
  return { complete: problems.length === 0, problems, unmapped, items };
}

const failure = (params, reason, message, extra = {}) => ({
  ok: false, operation: params.operation, feature_id: params.feature_id,
  ...(params.task_id !== undefined ? { task_id: params.task_id } : {}), reason, message, ...extra,
});

async function readFeature(params, context, options) {
  const r = await scaffoldTasks({ operation: "list", feature_id: params.feature_id }, context, options);
  if (!r.ok) throw Object.assign(new Error(r.message), { result: r });
  return r.data.feature;
}

/**
 * Prepare one scaffold_tasks request. Returns `{params}` to send to Scaffold, or `{refusal}` (a failed result)
 * when the request breaks the ownership rules. Requests other than add, decompose and design-finish pass through.
 */
export async function prepareFeatureOwnership(params, context, options = {}) {
  const { operation } = params ?? {};
  if (operation === "add" || operation === "decompose") {
    if (!Array.isArray(params.payload)) return { params };
    const forged = params.payload.find((t) => object(t) && typeof t.context === "string" && t.context.includes(OWNERSHIP_MARKER));
    if (forged)
      return { refusal: failure(params, "INVALID_ARGUMENTS", "Task " + forged.id + ": the " + OWNERSHIP_MARKER +
        " block is written only by scaffold_tasks; declare ownership with feature_ownership [{id, roles}] instead") };
    if (!params.payload.some((t) => object(t) && "feature_ownership" in t)) return { params };
    let feature;
    try {
      feature = await readFeature(params, context, options);
    } catch (error) {
      return { refusal: error.result ?? failure(params, "EXECUTION_ERROR", error.message) };
    }
    // Children narrow their parent. Only the feature's root (Scaffold's workflow.root_id, or else its only parentless
    // task) may be split without links of its own, because it owns every item. Any other parent without an ownership
    // block claims nothing, including an extra top-level issue created by `add`, so its children cannot claim either.
    const parent = operation === "decompose" && params.task_id !== undefined ? feature.tasks?.[params.task_id] : undefined;
    const parentless = Object.values(feature.tasks ?? {}).filter((t) => t.parent_id === null || t.parent_id === undefined);
    const rootId = feature.workflow?.root_id ?? (parentless.length === 1 ? parentless[0].id : null);
    const rootParent = parent !== undefined && params.task_id === rootId;
    const parentLinks = parent === undefined ? null : parseOwnership(parent.context) ?? (rootParent ? null : []);
    try {
      const payload = params.payload.map((t) => {
        if (!object(t) || !("feature_ownership" in t)) return t;
        const { feature_ownership: links, ...rest } = t;
        const normalized = validateLinks(feature, links, parentLinks);
        return { ...rest, context: (rest.context ?? "") + encodeOwnership(normalized) };
      });
      return { params: { ...params, payload } };
    } catch (error) {
      return { refusal: failure(params, "INVALID_ARGUMENTS", error.message) };
    }
  }
  if (operation === "design-finish") {
    let coverage;
    try {
      coverage = ownershipCoverage(await readFeature(params, context, options));
    } catch (error) {
      return { refusal: error.result ?? failure(params, "EXECUTION_ERROR", error.message) };
    }
    if (!coverage.complete)
      return { refusal: failure(params, "COMMAND_FAILED",
        "Feature constraint coverage incomplete: " + coverage.problems.join("; ") +
          ". Give each feature constraint an owning leaf (feature_ownership contribute) and a verifier ordered after it " +
          "(feature_ownership verify), using design-reopen and decompose where needed; nothing was recorded",
        { feature_ownership: coverage }) };
  }
  return { params };
}

/**
 * Ownership coverage after a successful design-phase mutation, reported with the requirement coverage so a gap is
 * fixed before design-finish. A failed read never reads as complete.
 */
export async function designOwnership(params, result, context, options = {}) {
  if (!result.ok || !designMutations.has(params.operation)) return undefined;
  try {
    return ownershipCoverage(await readFeature(params, context, options));
  } catch (error) {
    return { error: { reason: error.result?.reason ?? "EXECUTION_ERROR", message: error.message },
      retry: { operation: "list", feature_id: params.feature_id } };
  }
}
