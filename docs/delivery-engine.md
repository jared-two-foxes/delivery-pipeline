# Delivery Engine

A delivery is the work needed to take one feature instance from requirements
through checkpointed implementation and current validation. Publication and
human sign-off are independent operations. The engine is a library within
delivery-pipeline. It has no database, queue, daemon or background agent.

## Contract

[The public module](../src/delivery.mjs) takes a checkout and a feature ID.
A worker additionally supplies the expected ticket, branch and history baseline.
The inspection result is advisory. Each mutating tool must still check current
authority, task identity and repository state.

| Operation | Input | Output |
| --- | --- | --- |
| inspectDelivery | cwd, featureId, optional signal or outstanding host question | delivery.progress/v1 with normalized state and one action |
| deliveryProgress | same | Compact progress for CLI and MCP, with a verified result for complete |
| workerStep | cwd, scope, optional revision flag | prepare or execute with a skill and objective, or verify |
| verifyDelivery | cwd, scope | delivery.result/v1 or an error that prevents packaging |
| acknowledgedDecisions | cwd, scope, references | IDs found in bound design or attempt context |
| lastCheckpoint | cwd, scope | Optional commit for diagnostics only |

From the repository root, inspect the next action with the CLI.

```sh
echo '{"featureId":"SA-733"}' | delivery call delivery_next --stdin
```

An MCP caller uses the same name and arguments. The response contains a
feature ID, instance ID, design reference, graph revision and one action when
the feature exists. A missing feature has no instance. Inspect the original
ticket before initializing one, especially after a reset.

## Component inventory and data ownership

| Owner | Retains or controls | Consumers |
| --- | --- | --- |
| Scaffold | Feature identity, dependency graph, designs, approval, eligibility, attempts, claims, checkpoints and validation history | Delivery reads the ledger and submits explicit transitions |
| Git and workspace host | Checkout, HEAD, index, source and process isolation | Verification compares observations to retained receipts |
| Delivery Engine | Derived state and next action for this invocation | Pi, CLI, MCP and execution adapter |
| Agent and skills | Design choices, code changes, diagnosis, corrections and questions | Native tools apply authorized operations |
| Verification and checkpoint tools | Receipt authentication, review policy, Git checkpoint creation and recovery | Engine verifies a result through these same boundaries |
| Command, source and review adapters | Ordered execution, source modification and independent review | Existing tool workflows |
| Operator and host | Decisions, approvals, question transport, cancellation and session budget | The engine can surface a question. The host retains the pending interaction. |
| Daemon | Queue, work requests, dispatch, revision inputs, notifications and publication | Execution service supplies a workspace and returns a result |

## Derivation and execution

```mermaid
flowchart LR
    H[Host] --> E[Inspect delivery]
    E --> S[Scaffold snapshot and selection]
    S --> A[Next action]
    A --> H
    H --> T[Authorized tool or agent session]
    T --> S
    A --> V[Verify current result]
    V --> R[Bound delivery result]
```

[deliveryState and nextAction](../src/lib/delivery/engine.mjs) never modify the
input. The projection discards logs, prompts and implementation text. It retains
the binding, approval match, task status, checkpoint, interruption indicators
and validation applicability. Scaffold owns the dependency algorithm. When
selection is needed the adapter reads the feature again after selection and
rejects a changed snapshot. This trades additional CLI reads for compatibility
with the existing ledger API. It reserves no task.

| Observation in priority order | Next action |
| --- | --- |
| Outstanding host question | request-input |
| Missing feature or unfinished design | prepare-design |
| Invalid graph or conflicting active work | blocked |
| Missing direction approval | await-approval |
| Completed issue without a checkpoint | checkpoint |
| Active issue with a reserved invocation or a passing attempt | recover-attempt |
| Other active issue | resume-issue |
| All issues checkpointed | Resolve validation as described below |
| Eligible issue selected by Scaffold | implement-issue |
| No selection and a suspended issue | resume-issue after checking prerequisites |
| Remaining work without a safe selection | blocked |

For checkpointed work, an interrupted validation requires recovery. A recorded
failure requires diagnosis. An absent or stale result requires validation.
Accepted work reports historical sign-off. A current checked or independently
verified result is a candidate for verification. The engine authenticates the
retained result, plan, task receipts and live checkout before returning complete.
The result carries ticket, branch, baseline, head, status, evidence reference
and named check exit codes. A mismatched checkout, unchanged baseline, missing
artifact or stale binding prevents publication. Completion does not authorize
a push or imply human approval.

The [bounded loop](../src/lib/delivery/loop.mjs) used by Pi runs one fresh
session per eligible issue. After each session it checks the same feature
instance and design and requires a checkpoint. It stops at the requested
limit or the first action needing another capability. Agent prose cannot
advance this loop. CLI and MCP return one action per request. The worker asks
for a preparation or implementation skill and verifies separately. Pending
operator decisions or review feedback force an execution pass even when an
earlier result exists. A closed feature is never automatically recreated by
the engine.

## Rollout and limits

Ship delivery-pipeline before building a daemon worker that imports this API.
Old tools and ledger formats remain supported. No change to Conductor or
Executor is required. No approval, retry budget or agent session is created by
inspection. The existing task and recovery tools retain detailed retry and
amendment policy. A host must surface real questions and supply approved
answers. The engine cannot infer missing product requirements from a failed
check or convert a question into approval.

## Execution contract

[Delivery types](../src/lib/delivery/contract.mjs) distinguish the action proposed
by inspection, the outcome of a bounded run, and an authenticated delivery result.
Selection stays internal to inspection. Only successful verification can turn
`verify-result` into a `complete` progress action carrying `delivery.result/v1`.

Pi's `/implement-next` dispatches only `implement-issue`. Each invocation returns
an `ExecutionOutcome` with the issue IDs confirmed checkpointed during this run.

| Kind | Host responsibility |
| --- | --- |
| limit | Report the requested session bound was reached. |
| handoff | Surface the next action for a different handler, including validation or recovery. |
| blocked | Show the engine's reason and optional issue ID. |
| interrupted | Surface the human question or approval request, cancellation, or incomplete task and its next action. |
| failed | Report the inspect, execute or reconcile stage and error message. |

A session may return `{ cancelled: true }`. An optional abort signal is checked
between operations. The host owns stopping any in-flight child. On resumption,
inspect Scaffold again. Outcomes are ephemeral and confer no retry, approval
or publication authority. The CLI, MCP and worker wire formats are unchanged.

## Dispatching actions

Use `runDelivery(cwd, featureId, { handlers, max, signal, question })` from
`src/delivery.mjs` to run a bounded sequence. The default limit is one handler
invocation. Each host registers only the work it supports.

```js
const outcome = await runDelivery(cwd, featureId, {
  max: 3,
  handlers: {
    'implement-issue': ({ task, signal }) => startSession(task, signal),
    checkpoint: ({ task }) => recordCheckpoint(task),
    'validate-feature': ({ featureId }) => runChecks(featureId),
  },
});
```

Handlers receive the feature ID, proposed action, optional task identity and
abort signal. They may also handle `prepare-design`, `resume-issue`,
`recover-attempt` and `recover-validation`. Each handler must enforce its own
authorization and persist its work through the existing tools. It may report
cancellation or throw on failure. The engine re-inspects Scaffold after each
successful invocation. A handler's return value cannot establish completion.

The dispatcher stops for human decisions, blocks, unsupported actions and
the action limit. An unfinished issue can progress only to another registered
step for that same issue. Feature identity, branch and baseline must remain
stable. Only preparation may change the design reference. Repeating an action
for the same issue within a run yields a `stalled` interruption, preventing
implicit retries. Preparation distinguishes missing and unfinished designs.

When inspection selects `verify-result`, the public runner verifies evidence
against the inspected state, even at the action limit. This read consumes no
handler slot. Only this path returns a `complete` outcome. Pi's narrower
implementation command hands verification back to the host.

## Host adapters

The dispatcher and single-step adapters share `decideStep`. A host supplies
only the capabilities it owns. Authorization, validation and retained evidence
remain in the existing delivery tools.

| Host | Entry point | Execution boundary |
| --- | --- | --- |
| Pi command | `runImplementation(cwd, { featureId, max, runTask, signal })` | The engine discovers a sole feature when the ID is omitted. Pi starts one fresh session per selected issue. |
| CLI and MCP | `delivery_next` via `deliveryProgress` | Read one decision and verify any completion candidate. The caller invokes native tools separately. |
| Daemon worker | `workerStep` followed by `verifyDelivery` | The worker runs the requested skill in its own process. Revision feedback and outstanding decisions take precedence over a retained pass. |
| Embedded host | `runDelivery` | Explicit handlers execute in the bounded loop. |

Single-step calls supply no action handlers. The CLI and MCP expose the same
compact progress response. The worker defers authentication until its separate
verification stage, so a request to verify is never itself proof of success.

## Recovery and resumption

Call `runDelivery` again against the same checkout and feature. The engine
reconstructs the next step from Scaffold each time. It never stores a second
cursor or resets the consumed attempt count.

| Retained state | Handler input or stop |
| --- | --- |
| Open invocation | `recover-attempt` receives the in-flight reservation. Inspect it before doing any work. |
| Passed attempt or missing checkpoint | The recovery or checkpoint handler receives the passing receipt for finalization. |
| Suspended issue | The resume handler receives the suspension reference. After restoration the current handoff supersedes the old attempt. |
| Interrupted validation | The recovery handler receives the current validation attempt ID. |
| Design correction required | Stop with reason `design`. Reconcile the design through native tools. |
| Blocked attempt | A registered continuation handler requires `retryFrom` matching the current journal head or, for older records, the latest receipt. |

A missing or stale retry reference yields an interruption with reason `retry`.
Inspect the returned `recovery.reference` and diagnose the failure before
supplying it on a subsequent run. The dispatcher consumes that choice once
per invocation. Native tools still authenticate receipts, check the workspace,
and enforce approvals and retry limits. Without a registered handler, the host
gets the ordinary handoff. Read-only inspection never retries work.

A handler can return `{ question: 'Which tenant should be used?' }`. After
reconciliation the run stops with the question and any confirmed checkpoints.
The host retains and surfaces the question. Pass it as `question` while pending,
record the answer through the existing operator decision mechanism, then
resume without the pending question. Clearing a question grants no approval.
