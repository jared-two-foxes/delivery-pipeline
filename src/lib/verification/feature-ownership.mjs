// Ownership of the feature objective and feature constraints (SA-702).
//
// Scaffold keeps feature constraints as plain strings with no ids or links, so the pipeline names them and
// records which issue owns each one. The links live in each task's immutable Scaffold definition, as one
// canonical block on the last line of its context, written only by the scaffold_tasks wrapper. This module
// is pure: it reads the feature definition and Scaffold `list` task records and never invokes Scaffold, Git
// or the filesystem.
import { hash } from "../delivery-state/context-digest.mjs";

export const OWNERSHIP_MARKER = "pi.feature-ownership/v1";
export const OWNERSHIP_ROLES = ["contribute", "verify"];

const fail = (message) => { throw new Error("FEATURE_OWNERSHIP_INVALID: " + message); };
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => typeof v === "string" && !!v.trim();
const sorted = (values) => [...new Set(values)].sort();

/** Contract-item id of the feature objective: the same id deliveryContractItems has always used. */
export const objectiveItemId = (objective) => "feature_objective-" + hash(objective).slice(0, 16);
/** Contract-item id of feature constraint `index`: the same id deliveryContractItems has always used. */
export const constraintItemId = (constraint, index) => "feature_constraint_" + index + "-" + hash(constraint).slice(0, 16);

/** The feature objective and each feature constraint, with their stable ids: [{id, kind, text}]. */
export function featureItems(feature) {
  return [
    { id: objectiveItemId(feature.objective), kind: "objective", text: feature.objective },
    ...(feature.constraints ?? []).map((constraint, index) =>
      ({ id: constraintItemId(constraint, index), kind: "constraint", text: constraint })),
  ];
}

/** Validate a task's links and return them canonical: sorted by id, each with sorted unique roles. */
export function normalizeLinks(links) {
  if (!Array.isArray(links) || !links.length) fail("links must be a nonempty array of {id, roles}");
  const seen = new Set();
  return links.map((link, index) => {
    const where = "links[" + index + "]";
    if (!object(link) || Object.keys(link).sort().join() !== "id,roles")
      fail(where + " must be an object with exactly id and roles");
    if (!text(link.id)) fail(where + ".id must be a nonempty string");
    if (seen.has(link.id)) fail("duplicate link: " + link.id);
    seen.add(link.id);
    const { roles } = link;
    if (!Array.isArray(roles) || !roles.length || new Set(roles).size !== roles.length ||
        !roles.every((r) => OWNERSHIP_ROLES.includes(r)))
      fail(where + ".roles must be a nonempty unique list of: " + OWNERSHIP_ROLES.join(", "));
    return { id: link.id, roles: [...roles].sort() };
  }).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const blockLine = (links) => OWNERSHIP_MARKER + " " + JSON.stringify({ links: normalizeLinks(links) });

/** The text appended to a task context to record its links: a blank line, then the canonical block line. */
export function encodeOwnership(links) {
  return "\n\n" + blockLine(links);
}

/**
 * A task's links from its context, or null when it has none. The block must be the context's last line, appear
 * once and be in canonical form; the marker anywhere else, or a malformed block, is refused rather than guessed at.
 */
export function parseOwnership(context) {
  if (typeof context !== "string" || !context.includes(OWNERSHIP_MARKER)) return null;
  const last = context.split("\n").at(-1);
  if (!last.startsWith(OWNERSHIP_MARKER + " ") || context.indexOf(OWNERSHIP_MARKER) !== context.length - last.length)
    fail("the " + OWNERSHIP_MARKER + " block must appear once, as the last line of the task context");
  let data;
  try {
    data = JSON.parse(last.slice(OWNERSHIP_MARKER.length + 1));
  } catch {
    fail("the " + OWNERSHIP_MARKER + " block is not valid JSON");
  }
  if (!object(data) || Object.keys(data).join() !== "links") fail("the block must be {\"links\": [...]}");
  const links = normalizeLinks(data.links);
  if (blockLine(links) !== last) fail("the " + OWNERSHIP_MARKER + " block is not in canonical form");
  return links;
}

/**
 * Validate links a task is about to declare. Every id must name the feature objective or a feature constraint,
 * and a task whose parent declares links may only claim ids its parent claims (children narrow, never widen).
 */
export function validateLinks(feature, links, parentLinks = null) {
  const normalized = normalizeLinks(links);
  const known = new Set(featureItems(feature).map((i) => i.id));
  for (const link of normalized) {
    if (!known.has(link.id)) fail("unknown feature item " + link.id + " (not the feature objective or a feature constraint)");
    if (parentLinks && !parentLinks.some((p) => p.id === link.id))
      fail(link.id + " is not claimed by the parent issue; a child may only claim its parent's items");
  }
  return normalized;
}

/**
 * Ownership of every feature item over a Scaffold task graph (`list` records with id, parent_id, dependencies and
 * context; an array or an object keyed by id). The root is the feature's `workflow.root_id`, or else the only task
 * with no parent.
 *
 * Mirrors Scaffold's requirement coverage: contributors are leaves with `contribute`; verifiers are any task with
 * `verify`; a childless root contributes to and verifies everything. Each contributor needs a verifier that is the
 * same task or ordered after it (its transitive prerequisites: own and ancestor dependencies plus children), and
 * each verifier must be ordered after a contributor. The root always owns the objective, whatever the links say.
 * A task may also link the objective (for example the issue that verifies the integrated objective, SA-702.AC5),
 * which adds it as an owner beside the root; such links are optional and the objective never yields a problem.
 * A graph with no links at all is legacy (designed before SA-702): the root owns every item and there are no
 * problems.
 *
 * Returns {legacy, root, parents, items: [{id, kind, text, contributors, verifiers}], problems}, with sorted
 * sets and problems.
 */
export function ownershipGraph(feature, tasks) {
  const list = Array.isArray(tasks) ? tasks : Object.values(tasks ?? {});
  const byId = new Map(list.map((t) => [t.id, t]));
  // Scaffold names the root in its workflow; `add` may also create other top-level issues with no parent.
  const roots = list.filter((t) => t.parent_id === null || t.parent_id === undefined);
  const root = feature.workflow?.root_id ?? (roots.length === 1 ? roots[0].id : null);
  if (root === null || !byId.has(root)) fail("the task graph must have exactly one root");
  const parents = Object.fromEntries(list.map((t) => [t.id, t.parent_id ?? null]));
  const children = new Map(list.map((t) => [t.id, []]));
  for (const t of list) if (parents[t.id] !== null) children.get(parents[t.id])?.push(t.id);
  const links = new Map(list.map((t) => [t.id, parseOwnership(t.context)]));
  const legacy = [...links.values()].every((l) => l === null);
  const items = featureItems(feature);

  if (legacy)
    return { legacy, root, parents, problems: [],
      items: items.map((i) => ({ ...i, contributors: [root], verifiers: [root] })) };

  const problems = [];
  const known = new Set(items.map((i) => i.id));
  for (const [id, own] of links) {
    if (!own) continue;
    // Only the root (and a parentless task) may have children claim freely; any other parent without a block claims
    // nothing, exactly as scaffold_tasks enforces when the links are declared.
    const parentLinks = parents[id] === null || parents[id] === root ? null : links.get(parents[id]) ?? [];
    for (const link of own) {
      if (!known.has(link.id)) problems.push(id + " links unknown feature item " + link.id);
      else if (parentLinks && !parentLinks.some((p) => p.id === link.id))
        problems.push(id + " claims " + link.id + ", which its parent " + parents[id] + " does not claim");
    }
  }

  // Transitive prerequisites, as Scaffold computes them for requirement coverage.
  const direct = new Map(list.map((t) => {
    const required = new Set(t.dependencies ?? []);
    for (let p = parents[t.id]; p !== null && p !== undefined; p = parents[p])
      for (const d of byId.get(p)?.dependencies ?? []) required.add(d);
    for (const c of children.get(t.id)) required.add(c);
    return [t.id, required];
  }));
  const closure = new Map();
  const visit = (id) => {
    if (closure.has(id)) return closure.get(id);
    closure.set(id, new Set()); // cycle guard; Scaffold rejects cycles
    const reached = new Set();
    for (const d of direct.get(id) ?? []) {
      reached.add(d);
      for (const x of visit(d)) reached.add(x);
    }
    closure.set(id, reached);
    return reached;
  };
  const after = (v, c) => v === c || visit(v).has(c);
  const childlessRoot = children.get(root).length === 0;
  const holders = (itemId, role) => list
    .filter((t) => links.get(t.id)?.some((l) => l.id === itemId && l.roles.includes(role)) &&
      (role === "verify" || children.get(t.id).length === 0))
    .map((t) => t.id);

  const owned = items.map((item) => {
    let contributors = holders(item.id, "contribute");
    let verifiers = holders(item.id, "verify");
    if (childlessRoot || item.kind === "objective") {
      contributors = [...contributors, root];
      verifiers = [...verifiers, root];
    }
    contributors = sorted(contributors);
    verifiers = sorted(verifiers);
    if (item.kind === "constraint") {
      if (!contributors.length) problems.push(item.id + " missing contributor");
      if (!verifiers.length) problems.push(item.id + " missing verifier");
      for (const c of contributors)
        if (verifiers.length && !verifiers.some((v) => after(v, c)))
          problems.push(item.id + " contributor " + c + " has no verifier ordered after it");
      for (const v of verifiers)
        if (contributors.length && !contributors.some((c) => after(v, c)))
          problems.push(item.id + " verifier " + v + " is not ordered after a contributor");
    }
    return { ...item, contributors, verifiers };
  });
  return { legacy, root, parents, items: owned, problems: problems.sort() };
}

/**
 * One review role for a feature item and a task: `owned` when the task is the root, contributes to or verifies
 * the item, or is an ancestor of a task that does; otherwise `inherited` (a feature constraint: must not break)
 * or `deferred` (the objective), naming the owning issue ids. Callers refuse a graph with problems first; as a
 * last guard an item no issue holds falls to the root, as a requirement does, so `owners` is never empty.
 */
export function roleFor(graph, itemId, taskId) {
  const item = graph.items.find((i) => i.id === itemId);
  if (!item) fail("unknown feature item " + itemId);
  if (!Object.hasOwn(graph.parents, taskId)) fail("unknown task " + taskId);
  const owners = sorted([...item.contributors, ...item.verifiers]);
  const ancestorOf = (owner) => {
    for (let p = graph.parents[owner]; p !== null && p !== undefined; p = graph.parents[p])
      if (p === taskId) return true;
    return false;
  };
  if (taskId === graph.root || owners.includes(taskId) || owners.some(ancestorOf)) return { role: "owned" };
  return { role: item.kind === "constraint" ? "inherited" : "deferred", owners: owners.length ? owners : [graph.root] };
}
