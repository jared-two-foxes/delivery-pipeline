// Requirement traceability shared by execution, review, finalization and feature validation.
//
// Scaffold owns requirement identity, task roles and evidence associations. This module never stores
// requirements: it names them for the review protocol, derives a task's roles from Scaffold's own
// contributor/verifier sets, and judges independent review assessments against those roles.
import { createHash } from "node:crypto";

const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
const text = (v) => typeof v === "string" && !!v.trim() && !v.includes("\0");

/**
 * Review obligation id for a canonical requirement. The prefix keeps requirement ids apart from
 * dynamic obligations (`finding-`, `check-`, `amendment-`, `obligation-`) and task-local criteria,
 * so a requirement id from a ticket can never collide with, or be closed as, any of them.
 */
export const REQUIREMENT_PREFIX = "requirement:";
export const requirementObligationId = (id) => REQUIREMENT_PREFIX + id;
export const isRequirementObligationId = (id) => typeof id === "string" && id.startsWith(REQUIREMENT_PREFIX);

/**
 * This task's roles for one scoped requirement, derived from Scaffold's contributor/verifier sets (the
 * same sets Scaffold checks evidence against). A childless root holds every requirement implicitly, so
 * its link-derived `roles` are empty even though it must contribute and verify.
 */
export function taskRoles(requirement, taskId) {
  if (Array.isArray(requirement.contributors) && Array.isArray(requirement.verifiers))
    return [
      ...(requirement.contributors.includes(taskId) ? ["contribute"] : []),
      ...(requirement.verifiers.includes(taskId) ? ["verify"] : []),
    ];
  return [...(requirement.roles ?? [])].sort();
}

// Python's json.dumps(value, sort_keys=True, separators=(",", ":")) with its default ensure_ascii.
function pythonJson(value) {
  if (Array.isArray(value)) return "[" + value.map(pythonJson).join(",") + "]";
  if (value !== null && typeof value === "object")
    return "{" + Object.keys(value).sort().map((k) => pythonJson(k) + ":" + pythonJson(value[k])).join(",") + "}";
  if (typeof value === "string")
    return JSON.stringify(value).replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  return JSON.stringify(value);
}

/**
 * Digest of who must contribute to and verify one requirement: Scaffold's
 * `ticket_pipeline.lib.evidence.binding`. Scaffold refuses an evidence record whose binding is not the
 * current one, so a mismatch here can never be recorded, only rejected.
 */
export function requirementBinding(id, { contributors, verifiers }) {
  requireValue(text(id) && Array.isArray(contributors) && Array.isArray(verifiers),
    "Requirement binding needs the requirement id and its contributor and verifier sets");
  return createHash("sha256").update(pythonJson({ requirement: id, contributors, verifiers }), "utf8").digest("hex");
}

/** Requirement contract items of a delivery context: [{id, requirement, text, roles}]. */
export const requirementItems = (context) => (context?.contractItems ?? []).filter((i) => typeof i.requirement === "string");
/** Requirements this task must contribute to or verify: they need an explicit verified assessment. */
export const requiredRequirements = (context) => requirementItems(context).filter((i) => i.roles?.length > 0);
/**
 * Ids of everything else a review of this context is asked to answer: its open and added obligations and its
 * other contract items. An assessment that answers one of these exactly is that obligation's answer, so it can
 * never also be read as a non-canonical spelling of a requirement (one answer is never credited twice).
 */
export const reservedAssessmentIds = (context) => [
  ...(context?.obligations ?? []).map((o) => o.id),
  ...(context?.contractItems ?? []).filter((i) => typeof i.requirement !== "string").map((i) => i.id),
].filter((id) => typeof id === "string");
/**
 * Feature objective and constraint items this task owns (SA-702): they are review obligations, like required
 * requirements, and need an explicit `verified` assessment with evidence. Inherited and deferred items stay context
 * only. An item without a role (a context retained before roles existed) is never an obligation, so a retained
 * request re-derives exactly.
 */
export const isFeatureItemId = (id) => typeof id === "string" && /^feature_(objective|constraint_\d+)-/.test(id);
// An owned item that an approved amendment replaced is not asked again: the amendment's replacement obligation is.
export const ownedFeatureItems = (context) =>
  (context?.contractItems ?? []).filter((i) => isFeatureItemId(i.id) && i.role === "owned" &&
    !(context.amendments ?? []).some((a) => a.ids?.includes(i.id)));
/** Required feature items this review did not verify with evidence: [{id, assessed}]. */
export function unverifiedFeatureItems(context, review) {
  const assessments = Array.isArray(review?.obligation_assessments) ? review.obligation_assessments : [];
  return ownedFeatureItems(context).flatMap((item) => {
    const found = assessments.filter((a) => a?.obligation_id === item.id);
    if (found.length === 1 && found[0].disposition === "verified" && text(found[0].evidence)) return [];
    return [{ id: item.id, assessed: !found.length ? "not assessed" : found.length > 1 ? "assessed more than once"
      : found[0].disposition === "verified" ? "verified without evidence" : found[0].disposition }];
  });
}
/** Requirements visible to this task but assigned elsewhere: deferred, never satisfied here. */
export const deferredRequirements = (context) => requirementItems(context).filter((i) => !i.roles?.length);

/**
 * Matching key for a requirement assessment id: trimmed, lower-cased, with an optional leading
 * `requirement:` prefix (and whitespace around its colon) removed. Only used to recognise a reviewer's
 * non-canonical spelling of a required id; stored ids and evidence always stay canonical.
 */
export function requirementMatchKey(id) {
  if (typeof id !== "string") return null;
  const key = id.trim().toLowerCase().replace(/^requirement\s*:\s*/, "").trim();
  return key || null;
}

/**
 * Resolve a review's assessments to the given requirement items (`{id: "requirement:<id>", requirement}`).
 * An exact `obligation_id` match always wins. Otherwise an assessment whose id differs only by a missing
 * `requirement:` prefix, letter case or surrounding whitespace resolves to an item, but only when its key
 * matches exactly one item and exactly one remaining assessment, and no two items share the key. Only items
 * whose id carries the `requirement:` prefix are ever normalised; any other id needs an exact match. An
 * assessment that exactly answers one of the `reserved` ids (the other obligations the review was asked, see
 * reservedAssessmentIds) belongs to that obligation and is never normalised. Anything else stays unresolved:
 * nothing is guessed.
 *
 * Returns `{ byId: Map(canonical id -> {assessment, assessedAs}), normalisations }` where `assessedAs` is
 * the reviewer's own id when it was normalised (null for an exact match) and each normalisation is
 * `{requirement, canonical, assessed_as}`.
 */
export function resolveRequirementAssessments(items, review, reserved = []) {
  const assessments = Array.isArray(review?.obligation_assessments) ? review.obligation_assessments : [];
  const byId = new Map();
  // Exact answers to other requested obligations are theirs, reserved before any requirement alias is resolved.
  const others = new Set([...reserved].filter((id) => !items.some((item) => item.id === id)));
  const consumed = new Set(assessments.filter((a) => others.has(a?.obligation_id)));
  // Items claimed by more than one exact assessment: contested, so never resolved, not even by normalisation.
  const contested = new Set();
  for (const item of items) {
    const exact = assessments.filter((a) => a?.obligation_id === item.id);
    for (const a of exact) consumed.add(a);
    if (exact.length === 1) byId.set(item.id, { assessment: exact[0], assessedAs: null });
    else if (exact.length > 1) contested.add(item.id);
  }
  const keyed = (list, keyOf) => {
    const map = new Map();
    for (const value of list) {
      const key = keyOf(value);
      if (key === null) continue;
      map.set(key, [...(map.get(key) ?? []), value]);
    }
    return map;
  };
  // Every item takes part in collision detection, matched or not, so two required ids that differ only
  // by case can never be resolved by normalisation.
  const itemsByKey = keyed(items, (item) => requirementMatchKey(item.id));
  const assessmentsByKey = keyed(assessments.filter((a) => !consumed.has(a)), (a) => requirementMatchKey(a?.obligation_id));
  const normalisations = [];
  for (const item of items) {
    if (byId.has(item.id) || contested.has(item.id) || !item.id.startsWith(REQUIREMENT_PREFIX)) continue;
    const key = requirementMatchKey(item.id);
    const holders = itemsByKey.get(key) ?? [];
    const claims = assessmentsByKey.get(key) ?? [];
    if (holders.length !== 1 || claims.length !== 1) continue;
    const [assessment] = claims;
    byId.set(item.id, { assessment, assessedAs: assessment.obligation_id });
    normalisations.push({
      requirement: item.requirement ?? item.id.slice(REQUIREMENT_PREFIX.length),
      canonical: item.id,
      assessed_as: assessment.obligation_id,
    });
  }
  return { byId, normalisations };
}

/**
 * The id normalisations an attempt's review needed for this task's required requirements ([] when none). An
 * assessment carried forward from an earlier review (see carry-forward.mjs) keeps the spelling that review used
 * in `assessed_as`, so a verification-only retry still records how the requirement was originally counted.
 */
export function requirementNormalisations(context, review) {
  if (!context || !review) return [];
  const items = requiredRequirements(context);
  const { byId, normalisations } = resolveRequirementAssessments(items, review, reservedAssessmentIds(context));
  const carried = items.flatMap((item) => {
    const a = byId.get(item.id);
    return a && a.assessedAs === null && text(a.assessment.assessed_as) && text(a.assessment.carried_from)
      ? [{ requirement: item.requirement ?? item.id.slice(REQUIREMENT_PREFIX.length), canonical: item.id,
          assessed_as: a.assessment.assessed_as, carried_from: a.assessment.carried_from }]
      : [];
  });
  return [...normalisations, ...carried];
}

/**
 * Required requirement ids this review did not explicitly verify, with what the review said. Only a
 * `verified` assessment with evidence counts. `not_applicable` never waives required work (the mapping
 * is Scaffold's, not the reviewer's), and `unresolved`, an unrecognisable or ambiguous id or no
 * assessment leave it open. A recognisable non-canonical id is resolved by resolveRequirementAssessments.
 */
export function unverifiedRequirements(items, review, reserved = []) {
  const { byId } = resolveRequirementAssessments(items, review, reserved);
  return items
    .map((item) => {
      const a = byId.get(item.id)?.assessment;
      return {
        id: item.id,
        requirement: item.requirement,
        assessed: !a ? "not assessed"
          : a.disposition === "verified" ? (text(a.evidence) ? null : "verified without evidence")
          : a.disposition,
      };
    })
    .filter((r) => r.assessed !== null);
}

export function describeUnverifiedRequirements(open) {
  return open.length + " required requirement(s) not independently verified by this review: " +
    open.map((r) => r.id + " [" + r.assessed + "]").join(", ") +
    ". Each needs an obligation_assessments entry whose obligation_id is that exact id (including the `requirement:` prefix), disposition `verified` and concrete " +
    "evidence; `not_applicable` cannot waive required work. If the requirement truly belongs to another task, " +
    "correct the mapping through the issue design instead";
}
