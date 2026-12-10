// Versioned additive review context. Scaffold owns storage; receipts own execution proof.
import { isDeepStrictEqual as equal } from "node:util";
import { hash } from "./context-digest.mjs";
import { verificationChecks, meaningfulChecks, meaningfulTestEvaluator } from "../verification/checks.mjs";
import { git } from "../git/tree.mjs";
import {
  requirementObligationId,
  requirementBinding,
  isRequirementObligationId,
  requiredRequirements,
  deferredRequirements,
} from "../verification/requirements.mjs";
import { featureItems, ownershipGraph, roleFor } from "../verification/feature-ownership.mjs";
const requireValue = (ok, message) => {
  if (!ok) throw new Error(message);
};
const text = (v) => typeof v === "string" && v.trim() && !v.includes("\0");
const anchorName = (task, instanceId) => "refs/pi-delivery-journals/" +
  hash(instanceId ? { task, instanceId } : task);
const anchorBody = (j) => ({
  revision: j.revision,
  head: j.head,
  inflight: j.inflight,
  sequence: j.sequence,
  contextDigest: hash(j.context),
  contractDigest: hash(j.contract),
});
function deliveryAnchor(repository, task, journal, instanceId) {
  const read = (name) => {
    try {
      return {
        name,
        sha: git(repository, ["rev-parse", name]),
        body: JSON.parse(git(repository, ["show", name])),
      };
    } catch {
      return null;
    }
  };
  const current = read(anchorName(task, instanceId));
  if (current || !journal || !instanceId) return current;

  // A feature initialized before the instance-scoped journal change may still
  // have an active legacy anchor. Allow its *exact* persisted journal to
  // continue in place; never adopt a legacy anchor for a new empty graph.
  const legacy = read(anchorName(task));
  return legacy && equal(legacy.body, anchorBody(journal)) ? legacy : null;
}

export function assertDeliveryJournal(repository, task, journal, instanceId) {
  const prior = deliveryAnchor(repository, task, journal, instanceId);
  requireValue(
    journal ? prior && equal(prior.body, anchorBody(journal)) : !prior,
    "EVIDENCE_RECOVERY_REQUIRED: delivery journal and Git audit anchor disagree; restore retained history",
  );
  return prior;
}

export function anchorDeliveryJournal(repository, task, journal, next, instanceId) {
  const prior = assertDeliveryJournal(repository, task, journal, instanceId);
  const blob = git(repository, ["hash-object", "-w", "--stdin"], {
    input: JSON.stringify(anchorBody(next)),
  });
  git(repository, [
    "update-ref",
    prior?.name ?? anchorName(task, instanceId),
    blob,
    prior?.sha ?? "0".repeat(40),
  ]);
  return next;
}

/**
 * This task's role for the feature objective and each feature constraint, in featureItems order (SA-702).
 * With the task graph (`feature.tasks`, as Scaffold `list` returns it) roles come from the ownership mapping:
 * `owned`, or `inherited`/`deferred` with the owning issue ids. A caller holding only the feature definition
 * treats the task as the feature's only issue, which owns everything. A mapping with problems (an unowned or
 * unverified constraint, an unknown item, a child widening its parent, a misordered verifier) is refused before any
 * role is derived, so a malformed mapping never reaches a review context.
 */
function featureRoles(feature, task) {
  const items = featureItems(feature);
  if (!feature.tasks) return { root: task.taskId, roles: items.map(() => ({ role: "owned" })) };
  const graph = ownershipGraph(feature, feature.tasks);
  if (graph.problems.length)
    throw new Error("FEATURE_OWNERSHIP_INVALID: the feature's constraint ownership mapping is incomplete or " +
      "inconsistent, so this issue's contract roles cannot be derived: " + graph.problems.join("; ") +
      ". Correct the mapping through the issue design (design-reopen, then feature_ownership links)");
  return { root: graph.root, roles: items.map((i) => roleFor(graph, i.id, task.taskId)) };
}

/**
 * Contract items for one task. `requirements` is Scaffold's task-scoped requirement output
 * (`issue` context: stable id, text and this task's roles), never the whole feature definition,
 * so a task is bound only to the requirements it contributes to or verifies.
 *
 * A canonical requirement keeps Scaffold's own id (`requirement:<id>`), never a position or a digest of
 * its text, so the same requirement has the same id in every task, attempt, review and evidence record.
 * Task-local criteria and constraints stay separate, content-addressed items under their own prefixes.
 *
 * Every item carries exactly one `role` for this task (SA-702): `owned` (must deliver), `inherited` (a feature
 * constraint another issue owns: must not break) or `deferred` (the objective or a requirement another issue
 * owns). Inherited and deferred items name the owning issues in `owners`. The task's own criteria and
 * constraints are owned.
 */
export function deliveryContractItems(feature, issue, task, requirements) {
  if (!Array.isArray(requirements))
    throw new Error("TASK_CONTEXT_INVALID: task-scoped requirements from Scaffold are required");
  const ids = new Set();
  for (const r of requirements) {
    if (typeof r?.id !== "string" || !r.id || ids.has(r.id) || typeof r.text !== "string" || !Array.isArray(r.roles))
      throw new Error("TASK_CONTEXT_INVALID: scoped requirements need unique stable ids, text and roles");
    ids.add(r.id);
  }
  const item = (kind, value) => ({ id: kind + "-" + hash(value).slice(0, 16), text: value });
  // Feature objective and constraint ids come from the ownership model, so both always name the same items.
  const { root, roles } = featureRoles(feature, task);
  const [objective, ...constraints] = featureItems(feature).map(({ id, text }, i) => ({ id, text, ...roles[i] }));
  const own = (kind, value) => ({ ...item(kind, value), role: "owned" });
  return [
    objective,
    ...requirementContractItems(requirements, { root, taskId: task.taskId }),
    ...constraints,
    ...issue.acceptance_criteria.map((v, i) => own("issue_criterion_" + task.taskId + "_" + i, v)),
    ...(issue.constraints ?? []).map((v, i) => own("issue_constraint_" + task.taskId + "_" + i, v)),
  ];
}

/**
 * Requirement contract items from Scaffold's scoped output. With the contributor and verifier sets each item
 * also carries Scaffold's evidence `binding`, so the review is tied to the exact mapping it assessed. A
 * requirement this task holds a role for is `owned`; any other is `deferred`, naming its contributors and
 * verifiers as `owners`. A requirement no issue holds (empty or absent sets, as before design-finish) falls to the
 * feature root, as Scaffold's coverage does: it is `owned` when this task is the root (`root`, from the task graph)
 * and otherwise deferred to the root, so a deferred item never has an empty owner list. Without a known root the
 * item is deferred with no `owners`, as before.
 */
export function requirementContractItems(requirements, { root, taskId } = {}) {
  return requirements.map((r) => {
    const sets = Array.isArray(r.contributors) && Array.isArray(r.verifiers);
    const holders = sets ? [...new Set([...r.contributors, ...r.verifiers])].sort() : [];
    const unheld = !holders.length && typeof root === "string" && root;
    const owned = r.roles.length > 0 || (unheld && root === taskId);
    return {
      id: requirementObligationId(r.id), requirement: r.id, text: r.text, roles: [...r.roles],
      ...(owned ? { role: "owned" }
        : { role: "deferred", ...(holders.length ? { owners: holders } : unheld ? { owners: [root] } : {}) }),
      ...(sets ? { binding: requirementBinding(r.id, r) } : {}),
    };
  });
}

// An item without its role fields: requirement refreshes compare mappings, not the review roles derived from them.
const withoutRole = (items) => items.map(({ role, owners, ...rest }) => rest);

/**
 * Replace the requirement items of a persisted context with Scaffold's current ones. Requirements are
 * Scaffold's, not part of the original contract, so a mapping, role or text change after an approved
 * redesign must reach the next review. The change is retained as an update; original text, other items,
 * obligations and history are untouched. Returns the context unchanged when nothing differs.
 */
export function refreshRequirementItems(context, requirements) {
  const next = requirementContractItems(requirements);
  const previous = context.contractItems.filter((i) => typeof i.requirement === "string");
  if (equal(withoutRole(previous), withoutRole(next))) return context;
  const others = context.contractItems.filter((i) => typeof i.requirement !== "string");
  const refreshed = structuredClone(context);
  refreshed.contractItems = [...others.slice(0, 1), ...next, ...others.slice(1)];
  refreshed.updates.push({
    kind: "revise_requirements",
    text: JSON.stringify(next.map(({ requirement, text, roles, binding }) => ({ requirement, text, roles, binding }))),
    reason: "Scaffold's requirement mapping for this task changed; previous items remain in history",
  });
  return refreshed;
}

/**
 * Give a persisted context the current role of each of its contract items (SA-702). `items` are freshly derived
 * contract items for the same task (deliveryContractItems). Ids, text, obligations, the original text and earlier
 * updates are untouched; each changed role is recorded in one `revise_contract_roles` update, so a context created
 * before roles existed, or one whose ownership mapping changed in an approved redesign, reaches the next review
 * with current roles. Every item is covered, requirement items included: refreshRequirementItems compares
 * requirements without their roles, so a requirement item whose mapping is unchanged but whose role or owners are
 * missing or stale is given them here. Returns the context unchanged when every role already matches.
 */
export function refreshContractRoles(context, items) {
  const fresh = new Map(items.map((i) => [i.id, i]));
  const desired = (i) => {
    const f = fresh.get(i.id);
    return f && typeof f.role === "string" ? { role: f.role, ...(f.owners ? { owners: [...f.owners] } : {}) } : null;
  };
  const changes = context.contractItems.flatMap((i) => {
    const d = desired(i);
    return d && (i.role !== d.role || !equal(i.owners, d.owners)) ? [{ id: i.id, ...d }] : [];
  });
  if (!changes.length) return context;
  const refreshed = structuredClone(context);
  refreshed.contractItems = refreshed.contractItems.map((i) => {
    const d = desired(i);
    if (!d) return i;
    const { role, owners, ...rest } = i;
    return { ...rest, ...d };
  });
  refreshed.updates.push({
    kind: "revise_contract_roles",
    text: JSON.stringify(changes),
    reason: "Each contract item's role for this issue (owned, inherited, or deferred to the named issues) follows " +
      "the feature's ownership mapping; previous items remain in history",
  });
  return refreshed;
}

/**
 * The feature contract as the original review context states it: the objective, requirements and constraints,
 * each with this task's role (and the owning issues when it is not owned).
 */
export function featureContractSummary(feature, items) {
  const role = (i) => ({ role: i.role, ...(i.owners ? { owners: i.owners } : {}) });
  const ids = new Set(featureItems(feature).map((i) => i.id));
  const featureLevel = items.filter((i) => ids.has(i.id));
  return {
    objective: { id: featureLevel[0].id, text: featureLevel[0].text, ...role(featureLevel[0]) },
    requirements: items.filter((i) => typeof i.requirement === "string").map((i) =>
      ({ id: i.requirement, text: i.text, ...(i.source ? { source: i.source } : {}), roles: i.roles, ...role(i) })),
    constraints: featureLevel.slice(1).map((i) => ({ id: i.id, text: i.text, ...role(i) })),
  };
}

// Obligation ids the pipeline itself generates; a caller-chosen id may never use them.
export const RESERVED_OBLIGATION_PREFIXES = ["requirement:", "finding-", "check-", "amendment-"];

export function updateContext(
  current,
  updates,
  checks,
  normalize = true,
  approved = new Map(),
) {
  requireValue(
    Array.isArray(updates) && updates.length <= 64,
    "contextUpdates must be a bounded array",
  );
  const context = structuredClone(current),
    plan = structuredClone(normalize ? meaningfulChecks(checks) : checks);
  for (const raw of updates) {
    requireValue(
      raw && typeof raw === "object" && !Array.isArray(raw) && text(raw.reason),
      "Context update requires reason",
    );
    const allowed = {
      add_obligation: ["kind", "id", "text", "reason", "findingId"],
      annotate: ["kind", "text", "reason"],
      correct_assumption: ["kind", "text", "reason"],
      revise_design: ["kind", "text", "reason"],
      propose_addressed: ["kind", "findingId", "reason"],
      repair_check: ["kind", "checkId", "command", "useMeaningfulTestEvaluator", "reason"],
      add_check: ["kind", "check", "reason"],
      diagnose: ["kind", "text", "reason", "signature"],
      apply_amendment: ["kind", "reference", "reason"],
    }[raw.kind];
    requireValue(
      allowed && Object.keys(raw).every((k) => allowed.includes(k)),
      "Removing/weakening obligations or material scope changes require an approved design transition",
    );
    if (
      [
        "add_obligation",
        "annotate",
        "correct_assumption",
        "revise_design",
        "diagnose",
      ].includes(raw.kind)
    )
      requireValue(text(raw.text), "Context update requires text");
    if (raw.kind === "add_obligation") {
      const id = raw.id ?? "obligation-" + hash(raw).slice(0, 24);
      requireValue(
        text(id) && !context.obligations.some((o) => o.id === id),
        "Duplicate obligation identity",
      );
      // A discovered obligation is a separate, dynamic duty: it may never reuse or shadow a canonical
      // requirement or an original contract item, whose identity and text belong to Scaffold, nor claim an
      // id in a namespace the pipeline generates (review findings, failed checks, amendments).
      requireValue(
        !isRequirementObligationId(id) && !(context.contractItems ?? []).some((i) => i.id === id) &&
          (raw.id === undefined || !RESERVED_OBLIGATION_PREFIXES.some((p) => id.startsWith(p))),
        "Obligation id collides with a canonical requirement, an original contract item or a reserved " +
          "namespace (" + RESERVED_OBLIGATION_PREFIXES.join(", ") + "); omit id or choose another",
      );
      context.obligations.push({
        id,
        text: raw.text,
        status: "open",
        source: raw.findingId ?? "discovery",
      });
    }
    if (raw.kind === "propose_addressed")
      requireValue(
        context.obligations.some((o) => o.id === raw.findingId),
        "Unknown finding; agent claims cannot verify it",
      );
    if (raw.kind === "apply_amendment") {
      requireValue(
        approved.has(raw.reference),
        "Explicit authenticated user approval required for a material amendment",
      );
      context.amendments ??= [];
      requireValue(
        !context.amendments.some((a) => a.reference === raw.reference),
        "Amendment already applied",
      );
      const amendment = approved.get(raw.reference);
      requireValue(
        !amendment.ids.some(isRequirementObligationId),
        "Canonical feature requirements cannot be amended by a delivery amendment; change the feature design",
      );
      const amendmentId = "amendment-" + hash(raw.reference).slice(0, 24);
      requireValue(!context.obligations.some((o) => o.id === amendmentId), "Duplicate obligation identity: " + amendmentId);
      context.amendments.push(amendment);
      context.obligations.push({
        id: amendmentId,
        text: amendment.replacement,
        source: raw.reference,
        status: "open",
      });
    }
    if (raw.kind === "repair_check") {
      const c = plan.find((c) => c.name === raw.checkId);
      requireValue(c, "Unknown check identity");
      if (raw.useMeaningfulTestEvaluator === true) {
        requireValue(raw.command === undefined && c.successCondition,
          "Evaluator repair requires a retained evaluator and preserves the exact test command");
        const evaluator = meaningfulTestEvaluator(c.command);
        requireValue(evaluator, "Evaluator repair requires a recognized test runner");
        c.successCondition = evaluator;
      } else {
        requireValue(raw.useMeaningfulTestEvaluator === undefined, "Invalid evaluator repair flag");
        c.command = raw.command;
      }
    }
    if (raw.kind === "add_check") {
      requireValue(
        raw.check && !plan.some((c) => c.name === raw.check.name),
        "New check must have a new identity",
      );
      plan.push(...meaningfulChecks([raw.check]));
    }
    context.updates.push(structuredClone(raw));
  }
  verificationChecks({ checks: plan });
  context.verification = structuredClone(plan);
  return { context, checks: plan };
}

// The rendered context embeds one JSON blob between these markers. Exported so a caller can recognise it and
// compare criteria independent of key order (see criteriaIdentity).
export const CONTEXT_JSON_PREFIX = "\n\nVersioned issue context (original obligations above remain mandatory):\n";
export const CONTEXT_JSON_SUFFIX = "\nOriginal text remains retained. Apply only the concrete deltas authorized in approvedAmendments; independently verify replacement behavior and all remaining obligations.";

// How a review treats each contract item's role (SA-702). Emitted only for contexts whose items carry roles.
export const ROLE_INSTRUCTION =
  "\nEach item in `contractItems` has a `role` for this issue. Block only on what this issue owns: assess every " +
  "obligation in the request (owned requirements, owned feature objective/constraint items and open findings). " +
  "`inherited` items are feature constraints another issue (`owners`) delivers: this change must not break them, and " +
  "a change that contradicts one is reported as an ordinary blocking finding naming the constraint. `deferred` items, " +
  "and any work a named sibling issue owns, are not findings and need no response: their absence from this change is " +
  "expected, never `unresolved`; mention them at most in a non-blocking informational note.";

export function renderContext(c) {
  return (
    c.original +
    "\n\nApproved issue design " +
    c.design.reference +
    "\n" +
    c.design.summary +
    "\nVerification: " +
    c.design.verification +
    "\nApproval record: " +
    c.design.approval +
    CONTEXT_JSON_PREFIX +
    JSON.stringify({
      design: c.design,
      verification: c.verification,
      contractItems: c.contractItems,
      requirements: requiredRequirements(c).map(({ id, text, roles }) => ({ id, text, roles })),
      deferredRequirements: deferredRequirements(c).map(({ id }) => id),
      approvedAmendments: c.amendments,
      updates: c.updates,
      obligations: c.obligations,
    }) +
    CONTEXT_JSON_SUFFIX +
    "\nIndependent Review must explicitly assess each open obligation using obligation_assessments " +
    "[{obligation_id, disposition: verified|unresolved|not_applicable, evidence}]. " +
    "Agent claims are not verification. Explain coverage equivalence of command repairs; reject zero-test selection." +
    (requiredRequirements(c).length
      ? "\nThis task holds canonical feature requirements (`requirements`, with its contribute/verify roles). For EACH " +
        "entry in `requirements`, add one obligation_assessments entry whose obligation_id is that entry's `id` value " +
        "copied verbatim, including the `requirement:` prefix (for example `" + requiredRequirements(c)[0].id + "`), " +
        "never the bare requirement id; give disposition `verified` and concrete evidence from this change. " +
        "`not_applicable` cannot waive required work and any other disposition blocks completion."
      : "") +
    (deferredRequirements(c).length
      ? "\nRequirements in `deferredRequirements` are assigned to other tasks: they are context only, this task neither " +
        "satisfies nor waives them."
      : "") +
    (c.contractItems?.some((i) => i.role) ? ROLE_INSTRUCTION : "")
  );
}

export function validContextContinuation(previous, args) {
  if (!args.deliveryContext)
    return previous.args.requirements === args.requirements;
  const old = previous.args.deliveryContext;
  const next = args.deliveryContext;
  if (args.requirements !== renderContext(next)) return false;
  if (old?.schema !== "pi.delivery-context/v1" || next.schema !== "pi.delivery-context/v1") return false;
  return (
    old.original === next.original &&
    equal(old.updates, next.updates.slice(0, old.updates.length)) &&
    equal(
      old.amendments ?? [],
      (next.amendments ?? []).slice(0, old.amendments?.length ?? 0),
    ) &&
    old.obligations.every((o) =>
      next.obligations.some(
        (n) => n.id === o.id && n.text === o.text && n.source === o.source,
      ),
    )
  );
}
