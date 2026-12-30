// Shared Scaffold request and response contracts. No process or filesystem access.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
export const OPERATIONS = [
  "init",
  "add",
  "list",
  "start",
  "complete",
  "block",
  "fail",
  "retry",
  "decompose",
  "design-record",
  "design-finish",
  "design-reopen",
  "checkpoint-record",
  "issue-resume",
  "summary",
  "issue",
  "select",
  "design-select",
  "delivery-record",
  "direction-approve",
  "design-revise",
  "attempt-record",
  "history-foreign",
  "history-rewrite",
  "failure-record",
  "review-record",
  "artifact-put",
  "artifact-get",
  "requirements",
  "evidence-record",
  "evidence-equivalence",
];
const taskActions = new Set([
  "attempt-record",
  "evidence-record",
  "evidence-equivalence",
  "delivery-record",
  "issue",
  "start",
  "complete",
  "block",
  "fail",
  "retry",
  "decompose",
  "design-record",
  "checkpoint-record",
  "issue-resume",
]);
const inputActions = new Set([
  "design-revise",
  "evidence-record",
  "evidence-equivalence",
  "failure-record",
  "direction-approve",
  "attempt-record",
  "history-foreign",
  "history-rewrite",
  "review-record",
  "artifact-put",
  "artifact-get",
  "delivery-record",
  "init",
  "add",
  "complete",
  "decompose",
  "design-record",
  "design-reopen",
  "checkpoint-record",
  "issue-resume",
]);
const reasonActions = new Set(["block", "fail", "retry"]);
// Ledger references name a blob stored in the feature's ledger: sha256:<64 hex>.
export const isReference = (x) => typeof x === "string" && /^sha256:[a-f0-9]{64}$/.test(x);
const isCommit = (x) => typeof x === "string" && /^[a-f0-9]{40}$/.test(x);
const statuses = new Set([
  "pending",
  "in_progress",
  "completed",
  "blocked",
  "failed",
  "decomposed",
]);
const object = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const text = (x) => typeof x === "string" && !!x.trim() && !x.includes("\0");
const strings = (x) => Array.isArray(x) && x.every(text);
function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}
function fields(value, allowed) {
  requireValue(
    object(value) && Object.keys(value).every((k) => allowed.includes(k)),
    "Unexpected or invalid fields",
  );
}
export function designReference(context) {
  return "sha256:" + createHash("sha256").update(context, "utf8").digest("hex");
}
function validateDesign(feature) {
  requireValue(
    text(feature.context) &&
      feature.design_ref === designReference(feature.context),
    "Approved design digest mismatch; recover original design before continuing",
  );
}
export const REQUIREMENT_ROLES = ["contribute", "verify"];
const REQUIREMENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NO_CRITERIA =
  "Feature acceptance_criteria no longer exist: supply stable requirements [{id, text, source?}] " +
  "(ids come from the ticket or the user, never from list position)";
/** Canonical feature requirements: [{id, text, source?}] with stable, unique, author-chosen ids. */
export function validateRequirements(items) {
  requireValue(Array.isArray(items) && items.length > 0, "requirements must be a nonempty array of {id, text, source?}");
  const seen = new Set();
  items.forEach((r, i) => {
    const where = "requirements[" + i + "]";
    requireValue(object(r) && Object.keys(r).every((k) => ["id", "text", "source"].includes(k)),
      where + " must be an object with only id, text and source");
    requireValue(typeof r.id === "string" && REQUIREMENT_ID.test(r.id),
      where + ".id must match [A-Za-z0-9][A-Za-z0-9._-]* (a stable id such as the ticket's own, not a position)");
    requireValue(text(r.text), where + ".text must be a nonempty string");
    requireValue(r.source === undefined || text(r.source), where + ".source must be a nonempty string when present");
    requireValue(!seen.has(r.id), "Duplicate requirement id: " + r.id);
    seen.add(r.id);
  });
}
/** Links from an issue to feature requirements: [{id, roles: ["contribute"|"verify"]}]. */
export function validateRequirementLinks(links, where = "requirements") {
  requireValue(Array.isArray(links) && links.length > 0, where + " must be a nonempty array of {id, roles}");
  const seen = new Set();
  links.forEach((l, i) => {
    const at = where + "[" + i + "]";
    requireValue(object(l) && Object.keys(l).length === 2 && "id" in l && "roles" in l,
      at + " must be an object with exactly id and roles");
    requireValue(text(l.id), at + ".id must be a nonempty requirement id");
    const link = where + " link " + l.id;
    requireValue(Array.isArray(l.roles) && l.roles.length > 0,
      link + ": roles must be a nonempty unique list of: " + REQUIREMENT_ROLES.join(", "));
    const invalid = l.roles.filter((r) => !REQUIREMENT_ROLES.includes(r));
    requireValue(!invalid.length,
      link + ": invalid role " + invalid.map((r) => JSON.stringify(r)).join(", ") +
        "; roles must be a nonempty unique list of: " + REQUIREMENT_ROLES.join(", "));
    requireValue(new Set(l.roles).size === l.roles.length,
      link + ": duplicate role; roles must be a nonempty unique list of: " + REQUIREMENT_ROLES.join(", "));
    requireValue(!seen.has(l.id), where + ": duplicate requirement link " + l.id);
    seen.add(l.id);
  });
}
function definition(value, feature = false) {
  requireValue(!(feature && object(value) && "acceptance_criteria" in value), NO_CRITERIA);
  fields(value, [
    "id",
    "title",
    "objective",
    ...(feature ? ["requirements"] : ["acceptance_criteria"]),
    "context",
    "constraints",
    ...(feature
      ? ["design_ref", "baseline", "branch"]
      : ["dependencies", "origin", "requirements", "requirements_rationale"]),
  ]);
  requireValue(
    ["id", "title", "objective", ...(feature ? ["design_ref"] : [])].every(
      (k) => text(value[k]),
    ),
    "Definition requires nonempty id, title, objective and (for features) design_ref",
  );
  if (feature) validateRequirements(value.requirements);
  else
    requireValue(
      strings(value.acceptance_criteria) && value.acceptance_criteria.length > 0,
      "Task-local acceptance_criteria must be a nonempty string array (they are preserved as written)",
    );
  requireValue(
    value.context === undefined || typeof value.context === "string",
    "context must be a string",
  );
  requireValue(
    value.constraints === undefined || strings(value.constraints),
    "constraints must be a string array",
  );
  if (feature)
    requireValue(
      /^[a-f0-9]{40}$/.test(value.baseline) && text(value.branch),
      "Issue workflow requires full baseline and feature branch",
    );
  if (!feature) {
    // Every task says what it serves: requirement links with roles, or why it is supporting work.
    const linked = value.requirements !== undefined;
    const rationale = value.requirements_rationale !== undefined;
    requireValue(
      linked !== rationale,
      "Task " + value.id + " needs exactly one of requirements [{id, roles}] (what it contributes to or verifies) " +
        "or requirements_rationale (why it is supporting work with no requirement)",
    );
    if (linked) validateRequirementLinks(value.requirements, "Task " + value.id);
    else requireValue(text(value.requirements_rationale), "requirements_rationale must be a nonempty string");
  }
  if (!feature && value.origin !== undefined) {
    fields(value.origin, ["kind", "reference"]);
    requireValue(
      ["ticket", "design", "review", "discovery"].includes(value.origin.kind) &&
        text(value.origin.reference),
      "Invalid issue origin",
    );
  }
  if (!feature)
    requireValue(
      value.dependencies === undefined ||
        (strings(value.dependencies) &&
          new Set(value.dependencies).size === value.dependencies.length),
      "dependencies must be unique task IDs",
    );
}

export function validateRequest(params) {
  fields(params, ["operation", "feature_id", "task_id", "payload", "reason"]);
  const { operation, feature_id, task_id, reason } = params;
  let payload = params.payload;
  // Store the exact approved design in Scaffold itself; no second design store.
  if (operation === "init" && payload?.design_ref === "sha256:context") {
    requireValue(text(payload.context), "Approved design context is required");
    payload = { ...payload, design_ref: designReference(payload.context) };
  }
  // Pre-approval revision of the feature design; Scaffold refuses it once the direction is approved.
  if (operation === "design-revise") {
    requireValue(object(payload) && text(payload.context), "design-revise requires the full revised design context");
    // Requirements are replaced whole by stable id; unchanged ids keep identity, nothing is renumbered.
    requireValue(!("acceptance_criteria" in payload), NO_CRITERIA);
    fields(payload, ["context", "design_ref", "title", "objective", "requirements", "constraints"]);
    for (const field of ["title", "objective"])
      requireValue(payload[field] === undefined || text(payload[field]), field + " must be a nonempty string");
    if (payload.requirements !== undefined) validateRequirements(payload.requirements);
    requireValue(payload.constraints === undefined || strings(payload.constraints), "constraints must be a string array");
    payload = { ...payload, design_ref: designReference(payload.context) };
  }
  requireValue(OPERATIONS.includes(operation), "Unsupported operation");
  requireValue(text(feature_id), "feature_id is required");
  requireValue(
    operation === "design-reopen" || operation === "failure-record"
      ? task_id === undefined || text(task_id)
      : taskActions.has(operation)
        ? text(task_id)
        : task_id === undefined,
    "task_id is required only for task transitions/decompose",
  );
  requireValue(
    reasonActions.has(operation) ? text(reason) : reason === undefined,
    "reason is required only for block/fail/retry",
  );
  requireValue(
    operation === "requirements" ? true : inputActions.has(operation) ? payload !== undefined : payload === undefined,
    "payload is required only for init/add/complete/decompose",
  );
  if (operation === "init") {
    definition(payload, true);
    validateDesign(payload);
    requireValue(
      payload.id === feature_id,
      "Feature payload id must match feature_id",
    );
  } else if (operation === "add" || operation === "decompose") {
    requireValue(
      Array.isArray(payload) && payload.length > 0,
      "payload must be a nonempty task array",
    );
    payload.forEach((t) => definition(t));
  } else if (operation === "design-record") {
    fields(payload, ["summary", "verification", "approval", "disposition"]);
    requireValue(
      ["summary", "verification", "approval"].every((k) => text(payload[k])) &&
        ["leaf", "decomposed"].includes(payload.disposition),
      "Invalid approved issue design",
    );
  } else if (operation === "design-reopen") {
    fields(payload, ["reason", "reference"]);
    requireValue(
      text(payload.reason) &&
        (payload.reference === undefined || isReference(payload.reference)),
      "Reason required; a suspension reference must be a ledger reference (sha256:...)",
    );
  } else if (operation === "failure-record") {
    fields(payload, ["code", "message", "tool", "owner", "stage", "cause", "evidence", "next"]);
    requireValue(
      /^[A-Z][A-Z0-9_]{2,63}$/.test(payload.code) && /^[a-z][a-z0-9_]{0,63}$/.test(payload.tool) &&
        ["agent", "user", "bug"].includes(payload.owner) &&
        text(payload.message) && payload.message.length <= 2000 &&
        (payload.stage === undefined || (text(payload.stage) && payload.stage.length <= 64)) &&
        (payload.cause === undefined || (text(payload.cause) && payload.cause.length <= 4000)) &&
        (payload.evidence === undefined || isReference(payload.evidence)) &&
        (payload.next === undefined ||
          (Array.isArray(payload.next) && payload.next.length <= 5 &&
            payload.next.every((step) => text(step) && step.length <= 300))),
      "Invalid failure record",
    );
  } else if (operation === "checkpoint-record") {
    fields(payload, ["commit", "parent", "tree", "reference"]);
    requireValue(
      isCommit(payload.commit) && isCommit(payload.parent) &&
        isCommit(payload.tree) && isReference(payload.reference),
      "Invalid checkpoint",
    );
  } else if (operation === "issue-resume") {
    fields(payload, ["reference", "handoff"]);
    requireValue(
      isReference(payload.reference) && isReference(payload.handoff),
      "Suspension/handoff must be ledger references (sha256:...)",
    );
  } else if (operation === "direction-approve") {
    fields(payload, ["scope_digest", "capabilities"]);
    requireValue(
      /^[a-f0-9]{64}$/.test(payload.scope_digest) &&
        (payload.capabilities === undefined || strings(payload.capabilities)),
      "Invalid direction approval",
    );
  } else if (operation === "attempt-record") {
    fields(payload, ["attempt", "status", "receipt", "base", "tree", "issuer"]);
    requireValue(
      (payload.issuer === undefined || text(payload.issuer)) &&
        Number.isSafeInteger(payload.attempt) && payload.attempt >= 1 &&
        ["PASSED", "NEEDS_DESIGN", "BLOCKED"].includes(payload.status) &&
        isReference(payload.receipt) && isCommit(payload.base) && isCommit(payload.tree),
      "Invalid attempt record",
    );
  } else if (operation === "evidence-record") {
    fields(payload, ["feature_id", "instance_id", "requirement", "role", "result", "basis", "receipt", "tree",
      "binding", "design", "reference"]);
    requireValue(
      payload.feature_id === feature_id && text(payload.instance_id) && text(payload.requirement) &&
        REQUIREMENT_ROLES.includes(payload.role) && payload.result === "PASSED" &&
        ["checks", "independent-review"].includes(payload.basis) &&
        isReference(payload.receipt) && isReference(payload.reference) && isCommit(payload.tree) &&
        /^[a-f0-9]{64}$/.test(payload.binding) && isReference(payload.design),
      "Invalid requirement evidence association",
    );
  } else if (operation === "evidence-equivalence") {
    fields(payload, ["requirement", "role", "receipt", "tree", "reference"]);
    requireValue(
      text(payload.requirement) && REQUIREMENT_ROLES.includes(payload.role) &&
        isReference(payload.receipt) && isCommit(payload.tree) && isReference(payload.reference),
      "Invalid requirement evidence equivalence",
    );
  } else if (operation === "history-foreign") {
    fields(payload, ["from", "to", "source", "commits", "approval"]);
    requireValue(
      isCommit(payload.from) && isCommit(payload.to) &&
        ["user-commits", "upstream-merge"].includes(payload.source) &&
        isReference(payload.approval) && Array.isArray(payload.commits) &&
        payload.commits.length > 0 &&
        payload.commits.every((c) => object(c) && isCommit(c.commit) &&
          Array.isArray(c.parents) && c.parents.length > 0 && c.parents.every(isCommit) &&
          typeof c.subject === "string"),
      "Invalid foreign history range",
    );
  } else if (operation === "history-rewrite") {
    fields(payload, ["old_head", "new_head", "new_base", "history", "verification"]);
    requireValue(
      isCommit(payload.old_head) && isCommit(payload.new_head) && isCommit(payload.new_base) &&
        Array.isArray(payload.history) && isReference(payload.verification),
      "Invalid history rewrite",
    );
  } else if (operation === "requirements") {
    requireValue(
      payload === undefined ||
        (object(payload) && Object.keys(payload).every((k) => ["ids", "unmapped"].includes(k)) &&
          (payload.ids === undefined || (strings(payload.ids) && payload.ids.length > 0)) &&
          (payload.unmapped === undefined || typeof payload.unmapped === "boolean")),
      "requirements accepts only {ids?: requirement ids, unmapped?: boolean}",
    );
  } else if (operation === "artifact-put") {
    requireValue(object(payload), "Artifact must be a JSON object");
  } else if (operation === "artifact-get" || operation === "review-record") {
    fields(payload, ["reference"]);
    requireValue(isReference(payload.reference), "Invalid artifact reference");
  } else if (operation === "complete") {
    fields(payload, [
      "feature_id",
      "task_id",
      "result",
      "source",
      "reference",
      "summary",
    ]);
    requireValue(
      payload.feature_id === feature_id &&
        payload.task_id === task_id &&
        payload.result === "PASSED" &&
        ["source", "reference", "summary"].every((k) => text(payload[k])),
      "Completion requires task-bound PASSED evidence with source, reference and summary",
    );
  }
  return { ...params, payload };
}
// Scaffold's grouped CLI (`scaffold <group> <subcommand>`): each operation's command path.
// `requirements` has no group. The flat names still work in Scaffold, but are compatibility routes.
const COMMAND_GROUPS = {
  feature: { features: "list", init: "init", summary: "summary" },
  design: {
    "design-select": "select",
    add: "add",
    decompose: "decompose",
    "design-record": "record",
    "design-finish": "finish",
    "design-reopen": "reopen",
    "design-revise": "revise",
  },
  issue: {
    issue: "show",
    select: "select",
    start: "start",
    complete: "complete",
    block: "block",
    fail: "fail",
    retry: "retry",
  },
  internal: Object.fromEntries(
    [
      ["list", "snapshot"],
      ...[
        "direction-approve",
        "issue-resume",
        "checkpoint-record",
        "delivery-record",
        "attempt-record",
        "evidence-record",
        "evidence-equivalence",
        "history-foreign",
        "history-rewrite",
        "validation-start",
        "validation-record",
        "validation-invalidate",
        "validation-accept",
        "failure-record",
        "review-record",
        "artifact-put",
        "artifact-get",
      ].map((action) => [action, action]),
    ],
  ),
};
const COMMANDS = new Map([
  ["requirements", ["requirements"]],
  ...Object.entries(COMMAND_GROUPS).flatMap(([group, members]) =>
    Object.entries(members).map(([action, subcommand]) => [action, [group, subcommand]]),
  ),
]);
/** The Scaffold CLI command path for an operation, e.g. `issue` -> `["issue", "show"]`. */
export function scaffoldCommand(operation) {
  const command = COMMANDS.get(operation);
  if (!command) throw new Error("No Scaffold CLI command for operation: " + operation);
  return [...command];
}
/** CLI arguments and stdin for a validated request; `requirements` is a flag-based query. */
export function scaffoldArguments(params) {
  const { operation, feature_id, task_id, reason, payload } = validateRequest(params);
  const args = [...scaffoldCommand(operation), "--feature=" + feature_id];
  if (task_id !== undefined) args.push("--task=" + task_id);
  if (reason !== undefined) args.push("--reason=" + reason);
  if (operation === "requirements") {
    for (const id of payload?.ids ?? []) args.push("--requirement=" + id);
    if (payload?.unmapped) args.push("--unmapped");
    return { args, input: "" };
  }
  if (payload !== undefined) args.push("--input", "-");
  return { args, input: payload === undefined ? "" : JSON.stringify(payload) };
}
function validateTask(task, featureId, taskId) {
  requireValue(
    object(task) &&
      text(task.id) &&
      task.feature_id === featureId &&
      (taskId === undefined || task.id === taskId) &&
      statuses.has(task.status) &&
      (task.parent_id === null || text(task.parent_id)) &&
      strings(task.dependencies) &&
      Array.isArray(task.history),
    "Invalid task response or task identity mismatch",
  );
}
function validateContract(t) {
  requireValue(
    object(t) &&
      text(t.id) &&
      text(t.objective) &&
      strings(t.acceptance_criteria) &&
      t.acceptance_criteria.length > 0 &&
      strings(t.dependencies) &&
      strings(t.constraints) &&
      statuses.has(t.status),
    "Invalid issue contract",
  );
  if (t.requirements !== undefined) validateRequirementLinks(t.requirements, "Issue " + t.id + " requirements");
  if (t.design) {
    const { reference, ...body } = t.design;
    const canonical = JSON.stringify(
      Object.fromEntries(
        Object.entries(body).sort(([a], [b]) => a.localeCompare(b)),
      ),
    );
    requireValue(
      ["summary", "verification", "approval"].every((k) => text(t.design[k])) &&
        reference === designReference(canonical),
      "Scoped design digest mismatch",
    );
  }
}
export function validateResponse(data, params) {
  requireValue(object(data), "Expected JSON object");
  requireValue(data.schema_version === 3, "Unsupported schema_version; Scaffold ledger schema 3 required");
  requireValue(!Object.hasOwn(data, "error"), "Error in successful response");
  if (params.operation === "artifact-put" || params.operation === "review-record") {
    requireValue(isReference(data.reference), "Invalid artifact reference response");
    return;
  }
  if (params.operation === "artifact-get") {
    requireValue(object(data.artifact), "Invalid artifact response");
    return;
  }
  if (params.operation === "requirements") {
    requireValue(
      data.schema === "scaffold.requirements/v1" && object(data.feature) && data.feature.id === params.feature_id &&
        object(data.coverage) && Array.isArray(data.coverage.problems) && object(data.counts) &&
        Array.isArray(data.requirements),
      "Invalid scaffold.requirements/v1 response",
    );
    for (const r of data.requirements)
      requireValue(object(r) && text(r.id) && text(r.text) && Array.isArray(r.missing) &&
        Array.isArray(r.contributors) && Array.isArray(r.verifiers),
        "Invalid requirement record");
    return;
  }
  if (
    ["summary", "issue", "select", "design-select"].includes(params.operation)
  ) {
    const v = data.summary;
    requireValue(
      object(v) &&
        v.id === params.feature_id &&
        text(v.design_ref) &&
        ["design", "implement"].includes(v.phase) &&
        Number.isSafeInteger(v.task_revision) &&
        /^[a-f0-9]{64}$/.test(v.state_digest) &&
        /^[a-f0-9]{40}$/.test(v.baseline) &&
        text(v.branch) &&
        object(v.counts) &&
        object(v.coverage) && Array.isArray(v.coverage.problems) && object(v.requirements),
      "Invalid scoped feature summary",
    );
    if (params.operation !== "summary") {
      requireValue(Object.hasOwn(data, "context"), "Missing scoped context");
      if (data.context !== null) {
        const c = data.context;
        requireValue(
          c.schema === "scaffold.issue-context/v1" &&
            isDeepStrictEqual(c.feature, v) &&
            object(c.issue) &&
            text(c.issue.id) &&
            (params.operation !== "issue" || c.issue.id === params.task_id) &&
            strings(c.issue.acceptance_criteria) &&
            statuses.has(c.issue.status) &&
            ["ancestors", "prerequisites", "children", "requirements"].every((k) =>
              Array.isArray(c[k]),
            ) &&
            c.requirements.every((r) => object(r) && text(r.id) && text(r.text) && Array.isArray(r.roles) &&
              strings(r.contributors) && strings(r.verifiers)),
          "Invalid scoped issue context",
        );
        [c.issue, ...c.ancestors, ...c.prerequisites, ...c.children].forEach(
          validateContract,
        );
      } else
        requireValue(params.operation !== "issue", "Missing requested issue");
    }
    return;
  }
  const needsFeature = [
    "delivery-record",
    "init",
    "add",
    "list",
    "decompose",
    "design-record",
    "design-finish",
    "design-reopen",
    "design-revise",
    "checkpoint-record",
    "issue-resume",
    "direction-approve",
    "attempt-record",
    "history-foreign",
    "history-rewrite",
    "failure-record",
    "evidence-record",
    "evidence-equivalence",
  ].includes(params.operation);
  if (needsFeature) {
    requireValue(
      object(data.feature) &&
        data.feature.id === params.feature_id &&
        object(data.feature.tasks),
      "Invalid feature response or feature identity mismatch",
    );
    validateDesign(data.feature);
    validateRequirements(data.feature.requirements);
    requireValue(
      object(data.feature.workflow),
      "Recursive issue graph required",
    );
    {
      requireValue(
        data.schema_version === 3 &&
          /^[a-f0-9]{64}$/.test(data.feature.direction_scope) &&
          isCommit(data.feature.head) && isCommit(data.feature.base) && Array.isArray(data.feature.history) &&
          data.feature.workflow.kind === "recursive-issues/v2" &&
          ["design", "implement"].includes(data.feature.workflow.phase) &&
          data.feature.tasks[data.feature.workflow.root_id] &&
          data.feature.original_baseline === data.feature.baseline &&
          /^[a-f0-9]{40}$/.test(data.feature.baseline) &&
          text(data.feature.branch),
        "Unsupported issue workflow response",
      );
      for (const task of Object.values(data.feature.tasks))
        for (const d of task.designs ?? []) {
          const { reference, ...body } = d;
          const canonical = JSON.stringify(
            Object.fromEntries(
              Object.entries(body).sort(([a], [b]) => a.localeCompare(b)),
            ),
          );
          requireValue(
            ["summary", "verification", "approval"].every((k) => text(d[k])) &&
              ["leaf", "decomposed"].includes(d.disposition) &&
              strings(d.children) &&
              reference === designReference(canonical),
            "Issue design digest mismatch",
          );
        }
    }
    for (const [id, task] of Object.entries(data.feature.tasks))
      validateTask(task, params.feature_id, id);
  }
  if (!needsFeature) {
    validateTask(data.task, params.feature_id, params.task_id);
    const expected = {
      start: "in_progress",
      complete: "completed",
      block: "blocked",
      fail: "failed",
    }[params.operation];
    requireValue(
      expected
        ? data.task.status === expected
        : ["pending", "decomposed"].includes(data.task.status),
      "Unexpected transition status",
    );
  }
}


export function approvedIssue(feature, binding) {
  const task = feature.tasks[binding.taskId];
  requireValue(
    feature.workflow.phase === "implement" && task?.designs?.length === 1,
    "Entire issue graph must finish design before execution",
  );
  return task;
}
export function issueDesignRequirements(task) {
  const d = task.designs.at(-1);
  return (
    "\n\nApproved issue design " +
    d.reference +
    "\n" +
    d.summary +
    "\nVerification: " +
    d.verification +
    "\nApproval record: " +
    d.approval
  );
}
// Persisted policy is authoritative; callers supply only additional scope. Keep
// this idempotent for existing callers that already supply the canonical text.
export function issueRequirements(task, additional) {
  requireValue(
    typeof additional === "string",
    "Issue requirements must be a string",
  );
  const missing = [
    ...task.acceptance_criteria,
    ...task.constraints,
    issueDesignRequirements(task),
  ].filter((text) => !additional.includes(text));
  return additional + (missing.length ? "\n\n" + missing.join("\n") : "");
}
