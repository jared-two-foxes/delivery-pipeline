---
name: scaffold
description: >
  Persist the agent's recursive issue graph, approved designs, dependencies, phase
  transitions and verified lifecycle using native scaffold_tasks. Scaffold stores
  state. The Delivery Engine selects actions.
---

# Persistent issue graph

Use this reference for persisted feature state. Scaffold owns the graph,
eligibility, designs and history. Delivery Engine callers use `delivery_next`
for progression. Use `scaffold_tasks` for one explicit lifecycle operation.
Scaffold validates structure and association. The delivery evidence tools
authenticate verification, checkpoint and validation results.
A null selection alone cannot establish completion.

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
`init-feature` and record the new direction before work.
Never treat earlier receipts as eligible for checkpoint or continuation.

The task-only CLI groups its commands under `feature`, `design`, `issue` and
`internal` (see `scaffold <group> --help`). It supports `scaffold feature summary
--feature ID`, `scaffold issue show --feature ID --task ID`, `scaffold design
select --feature ID`, and `scaffold issue select --feature ID`. Inside the agent,
use the matching native `scaffold_tasks` operations (`summary`, `issue`,
`design-select`, `select`) rather than shelling out.

Read [operations](references/operations.md) for requirement and ownership links,
design operations, lifecycle fields, discovery, handoffs and journal details.
Prefer scoped summaries and issue reads. Never edit ledger files or fabricate
a receipt. Stop on missing authority or a changed feature instance.
