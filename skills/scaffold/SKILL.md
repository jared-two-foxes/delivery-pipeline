---
name: scaffold
description: >
  Persist the agent's recursive issue graph, approved designs, dependencies, phase
  transitions and verified lifecycle using native scaffold_tasks. Scaffold stores
  state; the agent designs and sequences; Conductor executes and verifies.
---

# Persistent issue graph

Use native **`scaffold_tasks`**, backed by the installed `scaffold` executable.
The agent owns reasoning, approvals, decomposition and sequencing. Scaffold owns its
task state as an append-only, hash-chained ledger per feature (`.scaffold/features/<feature>.<instance>/ledger.jsonl`, with receipts as artifacts beside it), protected by `.scaffold/.tasks.lock`, with dependencies and lifecycle history.
Never edit state files directly.



**Operator-only reset:** `scaffold feature close --feature ID` (or explicit `--all`; also
available as the older `scaffold clean`)
is a destructive administrative CLI outside the native `scaffold_tasks`
contract. Never invoke it autonomously, to recover blocked work, to bypass a
checkpoint/review, or to clear execution attempts. Only an operator may run it
after dry-run/confirmation or with their own explicit `--yes`. It only appends a
`feature-close` entry to the selected feature's ledger: nothing is deleted, and the lock,
Git work, source files and retained receipts are left intact. Cleaning invalidates active agent workflow authority, so stop stale
sessions/handoffs. A new `scaffold feature init` gets a distinct feature instance ID even
if the ticket, design and Git baseline are identical; complete
`init-feature` and obtain *fresh* direction approval before work.
Never treat earlier receipts as eligible for checkpoint or continuation.


There is **one** supported work-tracking model: the schema-3 recursive
feature/task graph (a ledger per feature). The former LIFO criteria stack is retired; never run
`scaffold stack` or `scaffold status` or use `.criteria-stack.json` as an
alternate state source. Historical stack files are not migrated or deleted.
The task-only CLI groups its commands under `feature`, `design`, `issue` and
`internal` (see `scaffold <group> --help`). It supports `scaffold feature summary
--feature ID`, `scaffold issue show --feature ID --task ID`, `scaffold design
select --feature ID`, and `scaffold issue select --feature ID`. Inside the agent,
use the matching native `scaffold_tasks` operations (`summary`, `issue`,
`design-select`, `select`) rather than shelling out.
 Native tools never automatically select the next
issue, generate code, retry implementation or claim verification from bookkeeping.
Use `init-feature` for ticket/requirements intake, approval, decomposition
and `design-finish` without implementation. Use `feature-delivery` for
multi-task implementation and final validation, `implement-task` for one
eligible issue, and `design` for independently requested designs.

The user provides a ticket; a feature retains its original objective, structured requirements,
branch and baseline; all graph nodes are issues. Existing API names remain
`task`, `task_id` and `tasks` in the current wire contract. Issue origin records whether it
came from the ticket, design, review or an implementation discovery.

## Initialize and design downward

Every call supplies `operation` and explicit `feature_id`. Repository scope is
the agent's current Git root; there is no arbitrary repo path or implicit current issue.

For a new feature initialize from the agreed ticket scope:

```json
{"operation":"init","feature_id":"F1","payload":{"id":"F1","title":"Client activity","objective":"Record and display activity","requirements":[{"id":"SA-1.AC1","text":"Recorded activity is displayed","source":"SA-1 acceptance criterion 1"},{"id":"SA-1.AC2","text":"Activity survives restart","source":"SA-1 acceptance criterion 2"}],"context":"Exact agreed ticket, constraints, original full Git baseline and feature branch","design_ref":"sha256:context","baseline":"<full original SHA>","branch":"feature/activity"}}
```

### Feature requirements

A feature's mandatory criteria are `requirements: [{id, text, source?}]`. Ids are stable and
author-chosen (the ticket's own labels, such as `SA-1.AC1`, or a short stable slug the user
agreed); they must match `[A-Za-z0-9][A-Za-z0-9._-]*`, are unique, and are **never** derived from
list position. `text` is the requirement as the source states it; `source` records provenance
(ticket identifier and item, or "user"). Every requirement is mandatory: there is no optional or
waived state. Feature `acceptance_criteria` no longer exist, and a legacy positional or
`acceptance_criteria` payload is refused, never translated. The root issue's criteria are derived
from the requirements by Scaffold.

Before the direction is approved, `design-revise` replaces the whole requirement set by id
(`{context, requirements, ...}`): unchanged ids keep their identity, removed ids are dropped and
cannot be reused, and nothing is renumbered. It is refused after approval and once any issue
design exists.

The adapter replaces `sha256:context` with the digest of the exact context. Retain
the returned reference. A root issue with the feature ID is created automatically;
full system design is not a prerequisite to initialization. Context/digest mismatch
blocks recovery. Existing immutable `path@full-commit-SHA` designs remain supported.

Call `summary`, then `design-select` to select an undesigned issue below an approved
parent/prerequisite contract. Selection never claims or starts work. Design only
this issue and its immediate responsibilities; use delegated authority from the overall feature direction approval.

If it requires smaller units, `decompose` with an atomic array of child definitions.
Every definition needs ID, title, narrow objective, task-local acceptance_criteria
(preserved as written), relevant context, inherited constraints, explicit dependencies
(`[]` when none) and **exactly one** of:

- `requirements: [{"id":"SA-1.AC1","roles":["contribute","verify"]}]`: the feature requirements
  this issue serves. `contribute` means this leaf implements it; `verify` means this issue (leaf or
  parent integration check) verifies it. Children may only narrow their parent's links.
- `requirements_rationale: "<why>"`: for supporting work with no requirement (for example a
  refactor that unblocks a contributor). It must justify the task; links and a rationale are
  mutually exclusive.

Coverage counts executable work only: each requirement needs a leaf contributor and a verifier that
is the same issue or ordered after it (a parent verifies through its descendants). The root owns
nothing once it has children. Unknown ids, widening beyond a parent, a missing link/rationale and
missing contributors or verifiers fail with the requirement id named; fix the mapping rather than
weakening a requirement. After each `add`/`decompose`/`design-record` the compact response lists
`coverage.unmapped`; resolve every entry before `design-finish`, which refuses an incomplete plan.
Feature constraints and the objective are owned the same way. A task in `add`/`decompose` may carry
`feature_ownership: [{"id":"feature_constraint_0-…","roles":["contribute","verify"]}]` naming the
feature items (`feature_objective-*`, `feature_constraint_N-*`) it owns. The ids and text are
listed in the compact response's `feature_ownership.items` (every design mutation, from `init` on) and
the gaps in `feature_ownership.unmapped`. scaffold_tasks validates the links (known
ids, roles, children narrow their parent) and stores them at the end of the task's context; never
write that block yourself. Every feature constraint needs an owning leaf contributor and a verifier
ordered after it, so `design-finish` refuses with "Feature constraint coverage incomplete" naming each
id. Issues that do not own a constraint receive it as inherited context: they must not break it but
are not asked to deliver it.
Query `requirements` (optional `{ids, unmapped}`) for per-requirement contributors, verifiers,
missing roles and evidence, or `summary` for coverage counts and plan status. Put
`Verification:` strategy, edge cases and expected outcomes in context. Optional
`origin: {kind: "ticket"|"design"|"review"|"discovery", reference: "<issue/evidence>"}`
records provenance. Forward dependencies within the batch are allowed; cycles,
missing dependencies and duplicates fail atomically. Children inherit ancestor
dependencies; downstream issues depend on the parent. Completed descendants remain
intact. Definitions are immutable; designs are separately retained records.

Record the confirmed design after adding its immediate children:

```json
{"operation":"design-record","feature_id":"F1","task_id":"F1","payload":{"summary":"Approved responsibility boundaries, interfaces, decisions and constraints","verification":"Actual checks and integration criteria","approval":"Agent-designed under overall feature authorization <actual reference>","disposition":"decomposed"}}
```

A leaf uses `disposition: "leaf"`. Scaffold binds the immediate children into a
content-addressed record; the adapter checks its digest. Reopening a design retains
old designs and invalidates unfinished descendant designs so they receive fresh
agent design. Completed designs/evidence are preserved. Record the actual overall authorization reference; label issue designs as agent-authored.

Continue `design-select` until all required nodes have confirmed designs. Then
`design-finish` transitions the graph to implementation. It refuses incomplete
designs. A null selection alone never grants execution authority.

## Implement upward

Use `summary` and `select` to select an eligible issue. **`select` returning null does not
necessarily mean the feature is complete.** It also returns null during Design,
while an issue is active, when a checkpoint is missing or when work is suspended.
Inspect the complete state. Recover its approved design and include the exact
Design-specified suffix in fixed Conductor requirements. The retained overall direction approval covers design and execution; do not ask per issue.

| Operation | Additional fields | Meaning |
| --- | --- | --- |
| `summary`, `select`, `design-select`, `design-finish` | none | Scoped phase/selection or explicitly finish design |
| `issue` | task_id | Current issue, its scoped requirements (stable ids, text, roles) and relevant contracts |
| `requirements` | optional payload `{ids, unmapped}` | Feature requirement traceability: contributors, verifiers, missing roles, evidence |
| `design-revise` | payload: context, optional requirements | Replace the design/requirement set before direction approval only |
| `list` | none | Explicit full-state diagnostics |
| `add` | payload: issue definitions | Add top-level/dependent corrections during Design |
| `decompose` | task_id, payload: children | Add immediate children during Design |
| `design-record` | task_id, payload: approved design | Persist delegated design decisions before implementation |
| `start` | task_id | Start one ready issue during Implement |
| `complete` | task_id, payload: evidence | Complete from actual PASSED evidence |
| `block`, `fail`, `retry` | task_id, reason | Explicit reconciled lifecycle transition |
| `design-reopen` | optional task_id, payload: reason and optional suspension reference | Return affected work to Design |
| `checkpoint-record` | task_id, payload: commit and reference | Native checkpoint bookkeeping after authentic Git commit |
| `issue-resume` | task_id, payload: reference and handoff | Native restoration bookkeeping after authenticated source handoff |

Only one issue may be active. Prerequisites and children must be completed; every
completed issue must have a checkpoint before another starts. Parents remain open
after children finish and need their own Conductor verification and checkpoint,
including an empty commit when no integration edits are needed.

## Evidence, checkpoints and final validation

Scaffold validates structure and association, not evidence authenticity.
**Scaffold's deterministic validation is not trusted Conductor verification.**
Inspect actual successful execution, checks with meaningful coverage, independent
APPROVED review and exact feature/issue/design/tree through
`inspect_conductor_evidence`. Missing/tampered/uncertain evidence leaves work open.
Complete using the actual receipt:

```json
{"operation":"complete","feature_id":"F1","task_id":"storage","payload":{"feature_id":"F1","task_id":"storage","result":"PASSED","source":"conductor","reference":"<actual retained reference>","summary":"Actual checks and independent review passed"}}
```

Then call feature-authorized `checkpoint_verified_task`. It authenticates the receipt,
commits the exact tree with Git provenance and records the checkpoint in Scaffold.
Do not invoke `checkpoint-record` manually as a substitute. If bookkeeping was
interrupted after committing, retry the native checkpoint with the same reference.
A checkpoint grants no execution, push or publishing authority. After all nodes
are completed/checkpointed, use approved `run_feature_checks`; all completed nodes
or `next: null` alone do not prove the root ticket has been delivered.

## Discoveries and interrupted work

Review findings within the approved solution stay in the same issue's correction
chain. New responsibilities/prerequisites return to Design. For unfinished active,
blocked or failed attempts use native feature-authorized `suspend_issue`: it preserves
source, staging, untracked files, all receipts and attempt counts in saved Git refs
and a retained stash, then reopens design on a clean baseline. Never stash/reset
from Bash or invoke `design-reopen` with a fabricated suspension reference.

Decompose the remaining work, redesign the affected contract within scope, design new issues,
finish the graph design and implement/checkpoint eligible prerequisites. Use
`resume_issue` to restore the saved work onto authenticated checkpoints; it returns
an explicit handoff and inherited continuation context. Complete native bookkeeping,
`start` the same issue and check `consumedAttempts`. After any consumed attempt,
call `continue_execution` with `resume.previousAttempt`. After zero attempts,
call `execute_and_review` with initial checks and no reference fields. Delivery
authenticates the restored handoff automatically. Three consumed attempts mean attempt four next. READY never
means PASSED. Conflicts or exhausted budgets block with evidence retained.

The execution `handoffRef` is an authenticated receipt, separate from a
`prepare_issue_handoff` context capsule. `start` may increment task_revision and
stale the context capsule; refresh it after the transition. Continue execution
with the same resume receipt, not a context reference. For ordinary check/source
failures, use the latest attempt receipt directly; suspension is for new design
responsibilities, not a prerequisite for patching forward. If lifecycle is blocked
or failed, `retry` then `start` the same issue, retaining the receipt chain and count.

Without unfinished implementation use `design-reopen` directly. Failed final
review creates new dependent issues after completed nodes; preserve all completed
nodes, commits and original criteria. Environmental failures are blocks, not
invented code issues. Do not use decomposition or retry to reset execution history.

On interruption reload the issue handoff and scoped summary/issue state, then
inspect relevant Git source/index and receipt references before mutating. Native
validators authenticate complete state and checkpoint history. Failed commands/timeouts
can follow a persisted mutation; query summary/issue before replaying; request full list only for unresolved diagnostics. For suspension or restore
use the returned suspensionRef/handoffRef to recover the same operation. Never
initialize a replacement feature to hide failures.

## Supported contract

Require the recursive issue graph and the schema-3 ledger. Older state is ignored and CLI
operations it does not know are rejected without modification. Install Scaffold and the delivery tools together;
there is no legacy-stack or task-state migration path in this workflow.

## Scoped context and persisted issue handoff

Use `scaffold_tasks` `summary` for phase, counts and state digest; `design-select`
for the next design issue; `select` for the next implementable issue; and `issue`
with explicit task_id to fetch one issue. Scoped context includes its approved
design, ancestor contracts, inherited prerequisite contracts and immediate children.
It omits lifecycle transcripts, sibling bodies and old executor inputs. Selection
is read-only and null never proves completion. The native tool accepts only `select` and `design-select` and returns compact
mutation acknowledgements. Full `list` remains an explicit diagnostic operation; native
verification continues to inspect complete state and receipts internally.

After selecting an issue, use native `prepare_issue_handoff` with featureId/taskId
and optional notes `{next_action, source_locations, open_questions}`. Save useful
navigation notes before ending the issue session. The returned reference identifies
an immutable context capsule bound to graph state, approved contracts, Git source,
index/HEAD and latest authenticated attempt. No implementation or graph transition
occurs. Notes are agent-authored reminders, never user approval or verification.

On a fresh context use `inspect_issue_handoff` with reference, or featureId/taskId
to discover the newest saved handoff. Inspect `applicable`; stale context is omitted
and a refresh instruction is returned. Prepare a fresh handoff after graph, source
or attempt changes. Refresh does not carry old notes automatically: inspect actual
state and reconcile open questions. `inspect_issue_attempt` retrieves exact retained
requirements/checks and consumed attempts without loading raw logs or executor
input. Retrieve full diagnostics through inspect_conductor_evidence only when needed.
Latest finding excerpts never establish that earlier findings were resolved.
These context tools grant no design/execution/checkpoint authority and never replace
receipt authentication, original obligations or invocation history.


## Single feature direction authority

Use approve_feature_direction once, from `init-feature` straight after `init` (a recorded direction, not a user approval gate), to record the overall direction and local
delivery scope. This is the sole confirmation; no separate conversational yes/no,
per-issue design approval or implementation confirmation. All design-record approval
strings must identify delegated authority and the actual reference, never claim the
user individually approved an issue. Local checks, independent reviews, verified
commits and recovery reuse that authority across sessions. Material changes outside
the agreed objectives/constraints return to the user. The final gate is mechanical build/test only; there is no whole-feature agent review.


## Delivery journal

The native delivery boundary uses internal delivery-record transactions for
versioned context, execution reservation, terminal receipt association and handoff
anchors. Scaffold applies expected-revision checks under its file lock and retains
all events. Do not call this internal operation to manufacture authority or mark a
finding independently verified. Its journal is bookkeeping, never PASSED evidence.
Native code authenticates receipts and the matching Git audit anchor before reuse.
Missing/corrupt history is a recovery blocker, not permission to initialize again.
