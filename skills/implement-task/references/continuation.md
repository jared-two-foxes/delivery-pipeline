### Recover a failed or blocked attempt

One call performs one attempt. If the attempt returns `NEEDS_DESIGN` or
`BLOCKED`, inspect the retained evidence and read
[Retry policy](retry-policy.md) before deciding whether to continue.
For an allowed correction, prepare new operations against the current tree and
call `continue_execution` with the continuation reference.

Inspect the returned receipt with `inspect_issue_attempt`; use its minimal `continuation`
receipt reference and supply new operations against the current source. The prior
attempt's `after` snapshot includes successfully applied edits even when checks
or Review failed. Keep `baseRef` at the original HEAD: the review covers the entire
cumulative diff. Do not reset files, delete receipts, reinitialize Scaffold, or
checkpoint unverified work. Do not replay already-applied operations or add identity
edits for unchanged files. Use `{"operations":[]}` for a checks-only retry.

If a check's command is wrong (for example `sh` is absent on native Windows), keep
the named checks in order and supply `contextUpdates` with `kind: "repair_check"`,
the original `checkId`, repaired `command` argv and `reason` explaining the failure
and equivalent coverage. This permits command changes,
not removing/renaming/reordering checks or changing success conditions. Keep the
original criteria and constraints retained. The repair reason and plan reach independent
Review and are retained in the authenticated attempt chain. Never change a command
to hide a failing test; scoping away from a failure proven pre-existing at the baseline is the one
exception (see [baseline evidence](checks.md#pre-existing-failures)). A changed verification contract requires explicit Design
recovery. Prefer direct executable/argv commands; when shell syntax is essential,
inspect the host first and use its available shell (`cmd /c` or PowerShell on native
Windows, `sh -c` only where installed). Preserve environment assignment/quoting semantics.

An engine assignment covers only its named action. Return control before starting a separate action.
If Scaffold is blocked/failed, inspect its state. Only with retry authority, use `retry` with the recovery reason,
then `start` the same issue. Those transitions do not reset receipts or consumed
attempts. A fresh context may discover the latest receipt through
`prepare_issue_handoff`. Inspect the receipt details with `inspect_issue_attempt`
when diagnosing a correction. Pass the applicable saved context reference as
`issueHandoffRef` to continue without copying the receipt hash. For stale context
or receipt prechecks, use the returned `prepare_issue_handoff` recovery action
and inspect the latest attempt before retrying. After `resume_issue`, return the handoff. On the next authorized implementation assignment, start the same issue and check `consumedAttempts`.

- Zero attempts — call `execute_and_review` with the current baseline, task,
  checkpoint settings, first check plan and fresh input. Delivery authenticates
  the restored handoff automatically. Omit both reference fields.
- One or more attempts — call `continue_execution` with the returned
  `resume.previousAttempt` and fresh input. For verification alone, use
  `input: '{"operations":[]}'`.

### Structured context and resumption

`contextUpdates` accepts add_obligation, annotate, correct_assumption, revise_design,
propose_addressed, repair_check, add_check and diagnose. Supply a reason per update.
After an approved redesign and authenticated issue resume, use
`repair_check` with `checkId`, `useMeaningfulTestEvaluator: true` and `reason`
to replace a malformed evaluator for a recognized test runner. Inherit the exact
commands and check order. Conductor runs the repaired check before review.
Original criteria remain immutable in the review context; material scope changes
and obligation removal go through Design approval. Findings have stable IDs;
propose_addressed is an author claim, never independent verification. Review must
explicitly assess every open obligation before checkpointing.

The review context lists the canonical feature requirements this issue contributes to or
verifies (`requirements`, ids `requirement:<id>` with its roles) and those assigned to other
issues (`deferredRequirements`, context only). Each required id needs a `verified` assessment
with evidence in this attempt's review; `not_applicable`, `unresolved` or a missing assessment
blocks the checkpoint, and the result names the id. Never work around this with an obligation,
an amendment or a rationale: canonical requirements cannot be amended here. If a requirement is
mapped to the wrong issue, correct the mapping through the issue design. On success the native
tools record the requirement evidence in Scaffold before completion; never call Scaffold for it.
`REQUIREMENT_SCOPE_CHANGED` at finalization means the mapping changed after review: run the issue
again under the current design. See src/tools/execute-and-review/docs/requirement-traceability.md.
Feature objective and constraint items carry a role for the issue: `owned` ones are obligations held
to the same rule; `inherited` constraints must not be broken (a breach is an ordinary blocking finding);
`deferred` items and work a sibling owns need no response. A review note about missing sibling work
is informational: do not annotate or correct for it. If an item is owned by the wrong issue, fix the
`feature_ownership` mapping through the issue design.

Empty operations support verification-only continuation. Optional
checkEnvironmentInputs declares non-secret files, variables and executables for
pure deterministic checks. Reuse requires exact source/index/HEAD, unchanged
commands/validators and matching measured environment. Unknown ambient state means
rerun checks. Reused receipts remain explicitly linked and authenticated. Recognized
Cargo, pytest, Vitest, Jest and Mocha test runs receive a meaningful-count validator
when no explicit semantic validator was supplied. Never weaken a validator to pass.

Current versioned-context chains continue on their original identity, baseline and
receipt links. Obsolete fixed-context attempts are rejected without migration. Scaffold's journal and Git audit anchor prevent
missing evidence from looking like a new run. A missing or contradictory anchor,
in-flight intent or receipt requires explicit recovery; no reset or reapproval.
See src/tools/execute-and-review/RECOVERY.md for runtime details and current limitations.

### Versioned continuation

Call `continue_execution` with either `previousAttempt` or `issueHandoffRef`, fresh exact `input` and optional structured
`contextUpdates`. Native tools inherit task identity, baseline, approval, checks and
all original obligations. Do not copy approval prose, hashes or requirements text.
Use add_obligation for discoveries, annotate/correct_assumption/revise_design for
in-scope evolution, repair_check for equivalent invocation repairs and add_check
for additional coverage. Every update needs a reason. Removing obligations or
material scope changes requires the explicit Design/approval transition.

A proposed_addressed claim never closes a finding. Independent Review must return
an explicit verified assessment for each open stable obligation ID, as part of each
issue's own review.

Use checkEnvironmentInputs only when all relevant inputs of deterministic checks
can be measured; otherwise omit it and rerun checks. No secrets belong in this
manifest. A reviewer-only repair can reuse matching source/index/HEAD, definitions,
environment and authenticated successful check evidence. Reused stages are linked
to their original receipts; they are not described as freshly executed checks.

INFRASTRUCTURE_PAUSED requires relevant repair or the permitted bounded probe after
cooldown. RESOURCE_PAUSED retains usage and needs an explicit allowance revision.
DIAGNOSIS_REQUIRED includes evidence-backed signatures; unsupported claims of
progress do not reset it. EVIDENCE_RECOVERY_REQUIRED means restore authoritative
proof or report the exact blocker. Preserve files, index, original baseline, Git
audit anchors and all receipts. Never reapprove unchanged direction to recover.

Material contract amendments use approve_delivery_amendment with the latest receipt
(or, before the issue's first attempt, its task identity instead of a receipt),
concrete original criterion/finding/constraint IDs, replacement and reason. A recorded
obligation that is wrong or stricter than the ticket must never leave the pipeline
blocked: ask the user to approve overriding it this way, rather than stopping because
no attempt exists. When a blocker comes from an obligation the agent itself recorded
(not from the ticket or from Scaffold state), say so. Only that exceptional
delta requests user confirmation. Apply its returned reference through
contextUpdates.apply_amendment; originals and invocation history remain retained,
and replacement behavior requires independent verification. For environment-only
credential rotation use `continue_execution` and `reviewProbe` with empty operations; failed probes are bounded
and throttled. Oversized review context can resume with an explicit
reviewContextMaxBytes allowance increase without dropping obligations.
