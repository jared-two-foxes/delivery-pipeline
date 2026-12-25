---
name: init-feature
description: Reconcile a ticket or supplied requirements with Scaffold, record direction and finish the issue designs without implementation.
---

# Prepare a feature

For a new feature read the [intake procedure](references/intake.md) for Linear discovery,
source constraints, stale work or conflicting scope. For a ticket use
`linear_get_ticket` or the host's read-only integration. Ask for missing
requirements. Inspect current source, repository, branch and full baseline.
Use `scaffold_tasks` summary before creating anything. Resume only the matching
existing feature across sessions. Preserve history, completed work and original
criteria. Never close or reset a feature. After operator closure, stop stale
sessions and reconcile surviving work before preparing a fresh instance.
Ask through the host about material ambiguity. Never invent product requirements.

For each pending answer put `[decision:REFERENCE] concise decision and its effect`
in the relevant design summary using the supplied reference. Check for duplicates,
omit secrets and stop if the decision cannot be safely incorporated.

Do not strengthen the ticket criteria. Present agent-added constraints separately.
When MCP is unavailable use the [CLI instructions](../../docs/codex-cloud.md)
for the same tools. Stop if neither transport is available.

## Record direction

Write a concise overall design direction and the intended local delivery scope:
design/decomposition, implementation, relevant checks and independent review,
verified local commits, final build/test checks, and necessary issue/rebase recovery.
Persist its exact text in feature context using `scaffold_tasks` `init` with the
requirements, immutable `design_ref: "sha256:context"`, original full Git baseline and
feature branch. Scaffold creates the root issue and derives its criteria from the requirements.
Before recording the direction, show the exact requirement set in chat (id, text, source for
each). If anything is wrong or missing, correct it with `design-revise` (the full
`requirements` set, ids unchanged where the requirement is unchanged) and show the revised set;
this is only possible before `approve_feature_direction`. Do not wait for a reply unless
ambiguity would change scope.

Call `approve_feature_direction` with the exact featureId and designRef.
This records the scope required by the tools. It grants no human consent.
Reuse a matching record. Do not ask the user to approve individual issue designs.
Scaffold validates structure and association. A material change requires
explicit authorization before proceeding.

## Design the issue graph downward

Conversational memory is not authoritative; authenticate persisted state and evidence.
Use `summary`, then `design-select` for
one eligible issue. Inspect only that issue's scoped context, ancestor contracts,
inherited dependencies and relevant source. Make detailed engineering decisions
within the approved direction yourself. Share concise progress when useful;
do not turn design previews into additional approval requests.

### One bounded design pass

Use `design` to produce the issue's bounded engineering contract; persist
that contract using the existing `design-record` operation. The design skill
itself must not initialize Scaffold, authorize implementation or invoke execution.

Every issue is mapped to the requirements it serves. Give each child `requirements`
links (`contribute` for leaves that implement a requirement, `verify` for issues that verify
it; use both when one leaf does both) **or** a `requirements_rationale` justifying it as
supporting work. Children claim only what their parent claims. Keep task-local
`acceptance_criteria` as written; they do not replace requirements. Include an explicit
verification role: a parent whose children contribute may carry the `verify` link for the
integrated behaviour. After each `decompose` read the compact `coverage.unmapped` list (or
query `requirements` with `{unmapped: true}`) and fix every gap, with no new user approval,
before `design-finish`.

Map feature constraints too. Give the issue that delivers (or guards) each feature constraint a
`feature_ownership` link (`contribute`) and give an issue ordered after it the `verify` role. Use the
ids and text in the compact `feature_ownership.items` catalog (returned from `init` on) and close every
gap in `feature_ownership.unmapped`. Other issues see that constraint
as inherited: they must not break it but are not reviewed for delivering it. Link the objective
only where an issue integrates it; the root always owns it.

Mandatory decomposition applies when the issue cannot be understood, implemented
and independently verified in one bounded scope. Add immediate children with
`decompose`; defer their internal details to their own design passes. Preserve
ancestor dependencies and completed descendants. Every child needs a stable ID,
objective, criteria, context, constraints and explicit dependencies. Put
`Verification:` strategy and edge cases in context; retain review/discovery origin.
Definitions remain immutable. Small changes use the root itself as the leaf.

Persist each agent-authored design with `design-record`:
`{summary, verification, approval, disposition: "leaf"|"decomposed"}`.
The existing `approval` field records delegated authority, for example:
"Agent-designed under overall feature direction authorization <actual reference>;
no separate user approval was requested for this issue."
Never claim the user approved an individual issue if they did not. Add a parent's
immediate children before recording its design. Reopened designs retain their
history and invalidate affected unfinished designs, which the agent redesigns autonomously.

Continue downward until every issue has a complete design and every requirement has a
contributor and an ordered verifier, then `design-finish`. If it refuses with
"Design coverage incomplete", the message names each requirement id and missing role: add or
re-link issues (`design-reopen` where needed) rather than weakening a requirement.
"Feature constraint coverage incomplete" names each unowned constraint id the same way.
No implementation may run before this entire graph design phase completes.
Scaffold validates structure and association, not authority or verification truth.


## Stop at the prepared-feature boundary

On successful `design-finish`, read `scaffold_tasks summary` and verify the
persisted graph is in Implement phase, every required issue has a recorded
design, and the original feature direction record is retained and applicable. A
single root leaf is valid for a small ticket. This skill **never** calls
`implement-task`, `execute_and_review`, `run_feature_checks`, starts an issue, edits
application source or creates a checkpoint. If the direction cannot be recorded, design
remains incomplete, or state authentication is inconclusive, stop and report the exact
phase/blocker.

Present the resulting design, requirements, dependency order and verification
strategy. Report unresolved decisions and return control.
