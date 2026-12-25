# Delivery architecture

The [engine contract](delivery-engine.md) defines progression and host results.
The [workflow guide](workflow-overview.md) covers commands and standalone skills.
The [library map](../src/lib/README.md) explains the implementation layers.

## Who owns each instruction?

| Decision | Owner |
| --- | --- |
| Eligible issues and durable transitions | Scaffold |
| Action selection, stop conditions and recovery dispatch | [Delivery Engine](../src/lib/delivery/engine.mjs) and [loop](../src/lib/delivery/loop.mjs) |
| Commands, protected branches and budgets | Operator through [delivery policy](delivery-engine.md#delivery-policy) |
| Action-specific objective and identifiers | [Session adapter](../src/lib/delivery/sessions.mjs) |
| Engineering judgement, design and correction | Assigned skill |
| Input schemas, authorization and evidence checks | Native delivery tools |
| User interaction, cancellation and subprocess lifecycle | Host adapter |
| Publication | User or explicitly authorized supervisor |

Pi adds host safeguards to the system prompt. Other hosts use the same skills
and tool definitions. Keep exceptional procedures in each skill's references.
A session can report a question or cancellation. Only reinspection of durable
state can establish progress.

## State

```
.scaffold/                       ignored and untracked; Delivery refuses to run if it is visible to Git
  features/<feature>.<instance>/
    ledger.jsonl                 append-only, hash-chained: every action, its payload and its state change
    artifacts/<sha256>           receipts, approvals, verifications, suspensions (content-addressed JSON)
  work/                          scratch: Conductor runs, boundaries, finalization, handoffs (not evidence)
```

| What | Where it lives | Written by |
|---|---|---|
| Feature, issue graph, designs, task status | the ledger (folded state) | Scaffold |
| Direction record | `direction-approve` entry | Scaffold, written by `approve_feature_direction` (no UI confirmation) |
| Task receipts | artifact, cited by an `attempt-record` entry | Delivery stores it, Scaffold records the attempt |
| Completion, checkpoints | `complete` and `checkpoint-record` entries | Scaffold, after Delivery verifies Git |
| Recorded history from base to head | `history` / `head` / `base` / `epochs` in the folded state | Scaffold (`checkpoint-record`, `history-foreign`, `history-rewrite`) |
| Feature validation results | `validation-*` entries; the full record is an artifact | Scaffold and Delivery |
| Failures | `failure-record` entry; the last 20 in `failures` in the folded state | Delivery, via Scaffold |
| The checkpoint commits themselves | Git; trailer `Pi-Checkpoint: <task>` | Delivery |

Scaffold enforces the rules between these (a completion must cite a recorded PASSED attempt; a checkpoint must
continue from the recorded head; `start` needs a matching approval; validation needs the recorded head). Delivery
confirms everything that needs Git, the Executor or the reviewer before appending.

**Failure reporting.** Every delivery tool (execute, checkpoint, validate, recovery, `scaffold_tasks`) is wrapped by
`src/lib/failure/tool.mjs`. A failure, whatever shape the tool returned it in, gains one `failure` object: `code`,
`message`, `cause`, `stage`, `evidence`, `owner` and `next`. `owner` says who acts: `agent` (fix and retry),
`user` (a decision or repair outside the agent's reach) or `bug` (the pipeline itself failed). `next` comes from the
one code-to-remedy table, `src/lib/failure/codes.mjs`, and a test fails if the pipeline emits a code that is not in it.
An exception a tool did not handle becomes an `INTERNAL_ERROR` failure with its cause, not a bare error. Failures that
leave no receipt are appended to the ledger (`failure-record`) so a person can see how a run went wrong; a
`NEEDS_DESIGN` attempt already has its receipt and is not logged twice. Recording is best effort and never replaces
the failure it describes.

**What is still outside the ledger.** A few Git refs keep saved source reachable so garbage collection cannot lose
it: `refs/pi-issue-suspensions/` (parked source), `refs/pi-task-recoveries/` (before/after trees of a handoff chain),
`refs/pi-checkpoints/` (a checkpoint commit in flight) and `refs/pi-delivery-journals/` (journal audit anchors).
They hold Git objects, not records. Replacing them with ledger artifacts is future work.

**Limits.** The chain makes edits to history detectable; it does not stop a process with write access from
appending a forged entry, and it cannot detect removal of the newest whole entries. The ledger is per checkout.

## Authority

| Grant | Granted by | Lasts | Covers |
|---|---|---|---|
| Feature direction | `approve_feature_direction` (recorded by `init-feature`, no UI confirm) | A `direction-approve` ledger entry; Scaffold computes and matches the scope digest | The whole local loop: design, implementation, checks, review, checkpoints, recovery. **Not** publish or merge. |
| Delivery amendment | `approve_delivery_amendment` | Per change | One concrete contract change |
| Foreign commits | `adopt_foreign_commits` (chat approval) | Recorded in the ledger | One named recorded head to new head range |
| Feature acceptance | `accept_feature` (chat approval) | A `validation-accept` ledger entry; ends at any later graph or history change, invalidation or new validation | The user's sign-off on one validated head. Grants nothing else: not publish, merge or change |

The optional `checkpointAuthorization` helper supports manual callers with
a trusted confirmation callback. Engine checkpoints use retained feature authority.

## Recovery

| Situation | Use |
|---|---|
| Not sure | `inspect_feature_drift` |
| Clean user commits between tasks | `adopt_foreign_commits` |
| You rebased between tasks | `rewrite_feature_history` |
| You rebased while a task was active | `suspend_issue`, `rewrite_feature_history`, `resume_issue` |
| Final checks blocked on stale requirement evidence after a corrective issue | `rebind_requirement_evidence` |
| A task failed or was interrupted | inspect the retained invocation and receipt before an authorized continuation |
| Checkpoint commit lost or interrupted | repeat `checkpoint_verified_task` |
| Need to park an issue and return to design | `suspend_issue`, then `resume_issue` |
| Never | edit the ledger by hand; run `scaffold feature close` (`scaffold clean`) as a recovery step (it only closes a feature now); reapprove to reset history |


## Background

- [Ledger design](decisions/ledger-design.md) records the original migration.
- [Superseding checkpoints](decisions/supersede-design.md) is a proposal.
