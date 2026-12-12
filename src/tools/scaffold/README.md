# Pi Scaffold task adapter

`index.ts` registers one `scaffold_tasks` tool. `src/tools/scaffold/adapter.mjs` validates requests,
resolves Pi's current Git repository root, and invokes the requested
grouped `scaffold GROUP SUBCOMMAND` command (for example `scaffold issue start`; see
`scaffoldCommand` in `src/lib/scaffold/contracts.mjs`) with explicit arguments and JSON stdin. Install
Scaffold with the schema-3 ledger API and grouped CLI (`feature`, `design`, `issue`, `internal`) on Pi's PATH.
The only supported persisted work model is the schema-3 recursive task graph, kept as one
append-only ledger per feature instance (`.scaffold/features/<feature>.<instance>/ledger.jsonl`,
with `artifacts/` beside it and one global `.scaffold/.tasks.lock`). A legacy `.scaffold/tasks.json`
is ignored, never read or rewritten; no criteria-stack commands, fallback or migration are supported. For human inspection
use `scaffold feature summary --feature ID`, `scaffold issue show --feature ID
--task ID`, `scaffold design select --feature ID` and
`scaffold issue select --feature ID`. In Pi, the native `scaffold_tasks`
tool exposes the same scoped operations.

Feature preparation flows from Linear or user requirements through
`/skill:init-feature`, using `/skill:design` for bounded engineering
contracts, to the persisted Scaffold task graph. `/skill:implement-task`
implements one eligible issue; `/skill:feature-delivery` sequences tasks and
owns final `validate_feature`. Pi remains the sole reasoning orchestrator;
Conductor is a generic conditional tool runner, not a Scaffold/Linear state
engine. No skill takes over Scaffold lifecycle ownership.

The extension peer dependencies match Pi's native `typebox` convention.

### Administrative clean is not a Pi lifecycle operation

`scaffold feature close --feature ID` and `scaffold feature close --all` (also
available as `scaffold clean`) are **human/operator CLI commands**, not part of `scaffold_tasks`. They require a dry-run/confirmation
or an explicit operator-provided `--yes`; Pi must never invoke them as retry,
recovery, or initialization fallbacks. No native `clean` tool or lifecycle
operation is registered.

Cleaning appends a `feature-close` entry to the selected feature's ledger. Nothing is deleted: the
ledger, its artifacts, Git commits, branches, worktrees, source files and `.scaffold/.tasks.lock`
are untouched. A closed feature is no longer listed or searched, so its receipts and direction
approval **cannot authorize** a freshly initialized feature: Scaffold gives each new feature
workflow a distinct `workflow.instance_id` and a new ledger, and the approval is an entry in that
ledger. If feature state is missing or was intentionally cleaned,
stop and explicitly re-run `/skill:init-feature` with fresh direction
approval; never infer authority from a matching old ticket, baseline or receipt.


The extension's Scaffold adapter owns the CLI protocol and safe state reads. For an
issue workflow, it requires a native authorization callback before reopening
design, recording a checkpoint, or resuming an issue. The tool and internal
delivery callers call `scaffoldTasks` directly with the
`authenticateIssueMutation` callback, which authenticates the evidence.
The extension formats the acknowledgement shown to Pi.

`lib/scaffold/` contains shared types and structural contracts. It exposes no
CLI, subprocess, or state-file access. The adapter consumes these validators.
Delivery callers own Scaffold reads and writes and supply fresh structures to
shared verification and authorization functions. Checkpoint creation lives in
`src/tools/checkpoint/`; handoff coordination lives in Execution Recovery.

### Structured requirements

A feature's criteria are `requirements: [{id, text, source?}]` with stable, author-chosen ids
(never list positions); the root issue's criteria are derived from them by Scaffold. Each issue
added by `add`/`decompose` carries `requirements: [{id, roles: ["contribute"|"verify"]}]` or a
`requirements_rationale`, and keeps its own task-local `acceptance_criteria`. `requirements`
(optional `{ids, unmapped}`) is a read-only, flag-based query (`--requirement`, `--unmapped`);
`summary` and scoped `issue`/`design-select` context carry coverage and the relevant requirements.
After a design-phase mutation the compact response includes `coverage.unmapped`, so gaps are fixed
before `design-finish` (which refuses with each missing requirement id and role). Pi and MCP hosts
share this one contract. Legacy feature `acceptance_criteria`, positional ids and the previous
workflow kind are refused, never translated; the ledger schema is unchanged (3) and the workflow
kind is `recursive-issues/v2`.

The tool itself never edits application source, invokes Conductor, automatically
decomposes or sequences tasks, retries operations, or owns a second state store.
Completion evidence is caller supplied, not authenticated. See [the Scaffold skill](../../../skills/scaffold/SKILL.md)
for the design and lifecycle operations, payloads, explicit lifecycle examples and resume guidance.
The tool schema has an object root for provider compatibility; operation-specific
required and forbidden arguments are validated again before launching Scaffold.

Run the mocked adapter tests and existing Conductor/Design regression tests from
the repository root:

```sh
node --test tests/workflow/scaffold.test.mjs tests/ledger/delivery-state.test.mjs tests/conductor/conductor.test.mjs tests/workflow/design.test.mjs
```

Include the isolated runtime-boundary and supplied-data authorization tests with:

```sh
node --experimental-test-module-mocks --test tests/ledger/delivery-state.test.mjs tests/pi-feature-authorization.test.mjs
```

Run the real CLI integration against an unmodified Scaffold checkout (Python 3.11+
and POSIX required for the test launcher):

```sh
SCAFFOLD_SOURCE=/absolute/path/to/scaffold node --test tests/workflow/scaffold.test.mjs
```

The test launches the real Scaffold console-entry-point dispatcher in isolated
temporary repositories. It exercises dependent tasks, interruptions, actual state
reload in a fresh adapter module, supplied evidence, failure/retry and recursive
decomposition. Evidence in tests is a fixture; tests do not run Conductor or claim
independent verification. The integration test skips explicitly without a source
checkout; mocked tests run in CI on Linux and Windows. The production tool always
uses `scaffold` on PATH, not this test launcher.

State access is limited to the current repository. The adapter rejects symlinked
`.scaffold` and `.scaffold/.tasks.lock` paths, and rejects unexpected file
types at those paths before CLI invocation. Scaffold uses the per-feature ledgers under
`.scaffold/features/` and the task-only `.scaffold/.tasks.lock`; no legacy `tasks.json`,
criteria-stack state, fallback or migration is supported. As with Scaffold's
own local file API, this is not a sandbox against concurrent hostile filesystem
changes. Timeouts, aborts and protocol failures never retry: a write may already
have persisted, so inspect full state with `list` before recovery.

New Design plans can pass `design_ref: "sha256:context"` on `init` with the exact
approved design in feature `context`. The adapter computes the digest before CLI
invocation and checks it on returned feature state. Scaffold uses schema 3 exclusively; older task-state files are ignored, never read or
modified. There is no workflow selector or alternate lifecycle; immutable Git revision references remain supported. Verification
strategies belong in task context, not invented schema fields. See the current
[workflow overview](../../../docs/workflow-overview.md) and
`tests/workflow/task-workflow.test.mjs` for planning, receipts and the checkpoint barrier.
