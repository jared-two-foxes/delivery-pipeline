---
name: feature-delivery
description: Follow Delivery Engine assignments for a feature, recover interrupted validation or run final mechanical checks.
---

# Deliver a feature

On **Engine dispatch**, perform only the assigned action and return control.
Never launch another delivery loop. Use native delivery tools or the
[CLI equivalents](../../docs/codex-cloud.md). Never make direct source edits.

For corrective design after independent review, group all blocking findings
into dependent issues on the same feature. Preserve existing checkpoints, cite
the review receipt in each new issue origin and finish design. Return control
before starting implementation. Never run an independent review inside a task.

## Standalone hosts

Inspect `delivery_next` with the featureId and `includeSession: true`.
Follow one returned assignment at a time, then inspect
again. Use `scaffold_tasks` for scoped state. Stop on a blocker, question,
missing authority, ambiguous identity or unchanged state. Preserve work and
receipts. Never close a feature to recover it. If a previously active feature
disappeared or its instance changed, stop. Require explicit new preparation.
Never reuse the old approvals, receipts or handoffs.

- A task handoff guides navigation. It cannot grant authority. Reuse the
  matching direction for local work without requesting per-issue approval.
- Preparation belongs to `init-feature` through `design-finish`. The direction
  record binds scope. It cannot substitute for human consent.
- Delegate one eligible issue to `implement-task`. Only native `execute_and_review`
  and `continue_execution` apply implementation changes. Keep completed descendants.
- For pending decisions, carry the supplied reference and answer into the
  relevant design or task context as `[decision:REFERENCE] concise decision and its effect`.
  Match the answer to the question, omit secrets and check retained context
  before adding it. Stop if unresolved.
- For missing prerequisites, oversized scope, review revisions or changed Git
  history, read [discovery and reconciliation](references/discovery.md).
  Address requested revisions before relying on a retained pass. Obtain
  explicit authorization for material scope changes.

## Final checks and interruption

For `recover-validation`, use `inspect_feature_validation` first. Match the
attempt and checkout. Preserve retained evidence. If no receipt exists,
use only trusted check settings and require recovery authority. Stop on
an active attempt, missing inputs or conflicting state. Never blindly retry.

For `validate-feature`, use `run_feature_checks` with the approved build and
test argument arrays, literal meaningful test marker and any integration checks.
Verify the original baseline, current HEAD, branch, design and all checkpoints.
Never invent commands, narrow approved coverage or infer success from exit alone.

Each requirement needs implementation and verification evidence. For
`REQUIREMENT_EVIDENCE_INCOMPLETE`, report the missing issue and role. When
corrective work changed the mapping, use `rebind_requirement_evidence` only
for evidence of the same unchanged requirement and role. Preserve its original basis. Return outstanding
work to the engine. Never mark missing evidence complete.

Report the recorded result. A mechanical pass is `checked`. Independent review is separate and optional. Do not call `validate_feature` for this gate.
For `accept_feature`, present the exact validated head and obtain explicit
user confirmation. Git and GitHub publishing requires a separate request
outside an active verification/correction loop. Never merge PRs.
