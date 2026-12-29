# Continuing a review that hit a limit

A verification-only continuation automatically prefers the previous model and checkpoint
when the caller has increased the exhausted turn, tool, time or cost allowance. The previous
receipt must bind the checkpoint digest, source and criteria, and the reviewer must have
performed successful tool work since the last resume. No limits are raised automatically.
The checkpoint is checked again by the input guard before and after review.

Omit `reviewResume` for automatic selection. Set it to false for a fresh review, or true to
require the checkpoint explicitly. Earlier receipts without a checkpoint digest support
explicit resume only. For example:

```
continue_execution { previousAttempt: <receipt>, input: '{"operations":[]}',
                     reviewResume: true, reviewMaxToolCalls: <higher> }
```

The adapter derives `--resume-from` from the previous attempt's retained output directory; it is
never taken from the caller. Review limits are cumulative across the resumed attempts, so raise
`reviewMaxToolCalls` / `reviewMaxTurns` by the headroom you want, as the usual resource-pause rule
already requires. `reviewWallClockBudgetSecs` restarts each attempt. Use the checkpoint's `progress`
(`tool_calls` versus `distinct_tool_calls`) to judge whether another increase is worthwhile: a
review that is still reading new files is making progress, one repeating itself is not.

Resuming is refused (`REVIEW_RESUME_UNAVAILABLE`, nothing applied) unless:

- the attempt continues a `previousAttempt` and its review stage left a resumable checkpoint (the
  review stopped on a limit, budget, cancellation, stall or model failure, not a finished review);
- the attempt applies no source operations, so the review continues over the tree it already
  examined (continuation already requires the tree to match the previous attempt's snapshot);
- the resolved base commit and the approved criteria are unchanged; `review-cli` rejects a
  checkpoint from a different request. The review is given the criteria plus per-attempt check
  evidence (which embeds the attempt number and receipt), so its requirements text differs every
  attempt. The checkpoint is therefore bound to a digest of the criteria alone (`--resume-identity`,
  taken from the stable requirements, not the evidence). Changing the criteria or the verification
  plan (a `repair_check` update) changes the identity and the resume is refused.
- the attempt belongs to a task: `reviewResume` without a task and `previousAttempt` is refused before
  anything is applied.

The flag is per attempt and is not inherited from the receipt being continued. Checkpoint arguments
(`reviewCheckpoint`, `reviewResumeFrom`) belong to the adapter: they are stripped from caller input and
from the retained args a continuation inherits, before anything validates them. Attempts retained
before checkpoints existed carry neither flag, so their command lists still reconstruct and
authenticate. Install a `review-cli` that supports `--checkpoint`, `--resume-from` and `--resume-identity`:
an older binary ignores unknown flags and would silently review from the start (or, with an older
`--resume-from` but no identity support, reject every native resume as a different request). Neither
is unsafe, but both waste the work. Feature
validation (`validate_feature`) does not yet resume its whole-feature review.

## Escalating to a stronger review model

A review that stops without a verdict can be retried on a stronger model. Supply the chain once,
weakest first, on any attempt; continuations inherit it:

```
execute_and_review { ..., reviewModel: "opencode/gpt-6-luna",
                     reviewEscalationModels: ["opencode/gpt-6.1-sol", "<strongest>"] }
```

Within an attempt the review is a fixed, hash-guarded Conductor command, so escalation happens
between attempts. When a continuation (`previousAttempt`) follows a review that stopped with
`INDETERMINATE` and reason `LIMIT_EXCEEDED`, `BUDGET_EXHAUSTED`, `SESSION_STALLED` or `MODEL_FAILURE`,
when automatic resume is unavailable the adapter selects the next distinct model after the one the previous attempt used and retains it as that
attempt's `reviewModel`, so the attempt reconstructs and authenticates like any other. The review
starts over on the new model.

- A budget stop with a configured dollar limit never automatically escalates.
- Completed verdicts (`APPROVED`, `CHANGES_REQUESTED`) never escalate. Authentication, network,
  provider, rate-limit, missing-engine and cancellation stops never escalate either; those are
  environmental and the existing infrastructure pause still applies.
- An explicit `reviewModel`, or `reviewResume`, on the continuation disables escalation for that
  attempt (resume continues the previous model's conversation).
- A changed `reviewModel` counts as a revised invocation budget, so it lifts a `RESOURCE_PAUSED`
  stop caused by the previous review's limit. The chain is therefore the spend authorisation: keep
  it short, and set `reviewMaxCostUsd` if cost matters.
- When the chain is exhausted the last model is reused; the attempt is not escalated further.
- `REVIEW_ESCALATION_MODELS` supplies the default chain when neither caller nor receipt specifies one.

## Starting on a stronger model for large changes

A cheap model that takes many turns on a large change can cost more than a stronger one. Routing is on by
default (`REVIEW_MODEL_ROUTES` overrides the routes and `[]` disables it; see
`src/tools/review/README.md`), so an attempt that has no `reviewModel`
starts on the model of the largest matching route, judged from the diff against `baseRef` and the size
of the approved requirements (the design is included, so large designs route up even on a first
attempt). The choice is retained as `reviewModel`, so continuations inherit it and escalation continues
from there. An explicit `reviewModel` always wins. Each attempt that reaches the review also appends a
line to the review telemetry file; summarize it with `node scripts/review-telemetry-summary.mjs`.


## Reviewing a correction

After a completed changes-requested verdict the adapter authenticates the prior task, source
boundary, check plan and review. The handoff compares the actual post-check Git tree with the
reviewed tree. For a limited edit it lists modified and blocking paths, supplies bounded prior
verified observations as leads, and requests small current diffs for up to eight other paths.
Every required assessment and open finding still needs a fresh answer. A prior approval never
carries across an edit. Added, deleted, high-risk or unclassifiable edits, scope changes,
missing objects and excessive context fall back to ordinary review. The seal rebuilds the handoff.
