// What each failure code means, who has to act, and what to do next. This is the one place that maps a
// code to a remedy; skills and tool results should not restate it. `owner` is who must act:
//   agent  the agent can fix this and retry
//   user   a person has to decide, approve or repair something outside the agent's reach
//   bug    the pipeline itself failed unexpectedly; stop and report it
// `info: true` marks a BLOCKED status that is a deliberate parked state, not a failure.
const A = "agent", U = "user", B = "bug";

export const FAILURE_CODES = {
  // Verification and review (execute_and_review)
  REQUIREMENTS_UNASSESSED: { owner: A, next: ["The review left the named required requirements unassessed; the source is not at fault. Retry verification only: {\"operations\":[]} with previousAttempt = this attempt. Operations are not re-applied; check results are reused on the unchanged tree where stage reuse allows.", "If the review stopped on a limit, the retry must also raise the exhausted budget or it stays RESOURCE_PAUSED: LIMIT_EXCEEDED needs reviewMaxTurns or reviewMaxToolCalls; BUDGET_EXHAUSTED (wall clock or cost) needs reviewWallClockBudgetSecs or reviewMaxCostUsd.", "A CANCELLED review pauses the same way: revise a review budget setting (for example reviewWallClockBudgetSecs or workflowTimeoutMs) in the retry.", "reviewResume: true is only an optional addition to that retry when a checkpoint exists."] },
  REQUIREMENT_UNRESOLVED: { owner: A, next: ["The reviewer assessed a required requirement unresolved or not_applicable; message quotes its reason. Fix what it describes and continue with previousAttempt, or correct the mapping through the issue design if the requirement belongs elsewhere."] },
  INCOMPLETE_VERIFICATION: { owner: A, next: ["Rerun the unchanged checks and review; PASSED needs successful execution, every requested check and an APPROVED independent review."] },
  REVIEW_SNAPSHOT_CHANGED: { owner: A, next: ["Source or index changed during the independent review. Do not edit files while it runs; continue with previousAttempt to rerun it."] },
  DIAGNOSIS_REQUIRED: { owner: A, next: ["The same failure keeps recurring. Record a concrete diagnosis with contextUpdates (kind: diagnose) and change the correction or plan before continuing."] },
  INFRASTRUCTURE_PAUSED: { owner: U, next: ["The review service or its configuration is failing. Preserve source and receipts; repair the service or credentials, then continue with one bounded attempt."] },
  RESOURCE_PAUSED: { owner: U, next: ["A time, output or context allowance was exhausted. Source was preserved; raise the relevant limit (for example reviewContextMaxBytes) and continue with previousAttempt."] },
  EXECUTABLE_NOT_FOUND: { owner: A, next: ["A required program is missing. Install or fix it, then continue with previousAttempt and empty operations; do not reapply source changes."] },
  EXECUTION_ERROR: { owner: A, next: ["The command run failed before producing a result. Read cause and the retained logs, fix the cause, then continue with previousAttempt."] },
  CHECK_MODIFIED_SOURCE: { owner: A, next: ["A verification check changed the source, so Review cannot accept its evidence. Swap its command for a read-only form (formatters: --check, no auto-fix flags) with contextUpdates kind repair_check, and continue with previousAttempt. Its changes are already in the working tree."] },
  STAGE_RECEIPT_MISSING: { owner: A, next: ["A stage stopped before retaining its receipt; message carries the stage's own error. If it says the source changed, do not edit files while a run is in flight and continue with previousAttempt; if it points at Pi or Conductor internals, report it."] },
  PROTOCOL_MISMATCH: { owner: B, next: ["Conductor or Review returned something Pi could not decode. Do not retry blindly; report this with the retained request and response."] },
  CANCELLED: { owner: U, next: ["The run was cancelled. Source and receipts are preserved; continue with previousAttempt when ready."] },
  WORKFLOW_TIMEOUT: { owner: U, next: ["The workflow ran out of time. Source and receipts are preserved; raise the time limit or narrow the checks, then continue with previousAttempt."] },
  OUTPUT_LIMIT: { owner: A, next: ["A command produced more output than allowed. Reduce its output, then continue with previousAttempt."] },
  INTERRUPTED_OR_RUNNING: { owner: A, next: ["An earlier attempt did not finish or is still running. Do not start another: inspect_issue_attempt for the latest receipt and continue from it."] },
  INVOCATION_RECOVERY_REQUIRED: { owner: A, next: ["The prior invocation has no terminal receipt. Confirm its process is gone, then call abandon_inflight_attempt; never replay operations."] },
  INVOCATION_MAY_BE_RUNNING: { owner: U, next: ["The invocation may still be running. Wait for it, or confirm its process is gone and call abandon_inflight_attempt with force."] },
  NOTHING_IN_FLIGHT: { owner: A, info: true, next: ["No invocation is open for this task; continue from its latest receipt with inspect_issue_attempt."] },
  TERMINAL_RECEIPT_EXISTS: { owner: A, next: ["A terminal receipt already exists; continue with it as previousAttempt instead of abandoning."] },
  ABANDON_FAILED: { owner: B, next: ["Closing the interrupted invocation failed; message carries the cause. Nothing was changed; report it."] },
  RESTORE_UNSAFE: { owner: U, next: ["Restore needs HEAD at the task base commit. Reconcile history yourself, or close the attempt without restore."] },
  EXTERNAL_CHANGES_RECONCILED: { owner: A, info: true, next: ["The outside working-tree changes are recorded and consumed one attempt. Continue with the returned receipt as previousAttempt; checks and review re-run on the current tree."] },
  NOTHING_TO_RECONCILE: { owner: A, info: true, next: ["The working tree already matches the latest receipt; continue with it as previousAttempt."] },
  NOT_STARTED: { owner: A, next: ["The task has no delivery journal yet; start it with execute_and_review instead of reconciling."] },
  UNSUPPORTED_ZERO_ATTEMPT: { owner: U, next: ["No attempt has run since this handoff, so there is no receipt to reconcile from. Restore the tree to the handoff state, or suspend and resume the issue."] },
  RECONCILE_FAILED: { owner: B, next: ["Recording the outside changes failed; message carries the cause. Nothing in the source was changed; report it."] },
  INVOCATION_ABANDONED: { owner: A, info: true, next: ["The interrupted attempt is closed and consumed. Continue with the returned receipt as previousAttempt and empty operations."] },
  TERMINAL_RECEIPT_PENDING: { owner: B, next: ["Another process holds the terminal receipt. Retry once; if it persists, report it."] },
  EVIDENCE_RETENTION_FAILED: { owner: B, next: ["The result could not be stored in the ledger. Check that Scaffold is installed and the ledger is writable; do not reapply operations."] },
  REVIEW_FAILED: { owner: A, next: ["The independent review did not produce a result. Retry once; if it fails again, check the review service and credentials (INFRASTRUCTURE_PAUSED guidance applies)."] },
  INVALID_CONFIGURATION: { owner: U, next: ["A review setting from the environment is invalid (for example REVIEW_MODEL_ROUTES); message names it. Fix the variable; nothing was changed."] },
  TIMEOUT: { owner: U, next: ["A subprocess exceeded its deadline. Source was preserved; raise the time budget or narrow the work, then retry."] },
  CLEANUP_FAILED: { owner: A, next: ["Temporary review files could not be removed. The review result is unaffected; clear them manually if they persist."] },
  // Requests and Scaffold responses
  INVALID_ARGUMENTS: { owner: A, next: ["The request was malformed. Read message for the field, correct the arguments and retry; nothing was changed."] },
  INVALID_RESPONSE: { owner: B, next: ["Scaffold returned a response Pi could not validate. Check that the installed Scaffold matches Pi (schema 3) and report this with message."] },
  SCAFFOLD_FAILED: { owner: A, next: ["Scaffold refused or failed the operation; message carries its reason. Correct the request or state and retry; inspect with summary first."] },
  TASK_CONTEXT_INVALID: { owner: A, next: ["The task binding or design context could not be validated. Check task.featureId, taskId and designRef against scaffold_tasks issue, then retry."] },
  GUARDED_TOOL_FAILED: { owner: A, next: ["A guarded tool failed while running. Read cause and the retained logs, fix it, then continue with previousAttempt."] },
  // Continuation inputs
  CONTINUATION_INPUT_INVALID: { owner: A, next: ["Call continue_execution with one receipt or handoff and fresh input. Use contextUpdates for changes."] },
  CONTINUATION_INPUT_CONFLICT: { owner: A, next: ["Omit both continuation fields on a first attempt. For recovery pass only issueHandoffRef or only previousAttempt."] },
  CONTINUATION_HANDOFF_INVALID: { owner: A, next: ["The handoff reference is invalid or unreadable. Use inspect_issue_handoff to find the right reference, or prepare_issue_handoff for a new one."] },
  CONTINUATION_HANDOFF_STALE: { owner: A, next: ["The graph, source or attempt chain changed since that handoff. Run prepare_issue_handoff again, or continue from the latest receipt with inspect_issue_attempt."] },
  CONTINUATION_CONTEXT_INVALID: { owner: A, next: ["The continuation could not be applied. Read message; inspect_issue_attempt returns the exact continuation to use."] },
  // Check selection
  BROAD_CHECK_UNJUSTIFIED: { owner: A, next: ["A task check would run the whole suite. Narrow it with a test name, file, package or filter, or record why with broadCheckJustifications [{check, reason}]. Nothing was applied."] },
  BROAD_CHECK_JUSTIFICATION_INVALID: { owner: A, next: ["broadCheckJustifications must be an array of {check, reason} entries naming checks in the plan. Correct it and retry."] },
  // Independent review engine (reported in conductor.review.reason)
  AUTHENTICATION_FAILURE: { owner: U, next: ["The review service rejected its credentials. Repair the credential or configuration, then continue with one bounded attempt."] },
  NETWORK_FAILURE: { owner: U, next: ["The review service could not be reached. Wait or repair the connection, then continue with one bounded attempt after the cooldown."] },
  PROVIDER_FAILURE: { owner: U, next: ["The review provider failed. Wait or switch provider, then continue with one bounded attempt after the cooldown."] },
  PROVIDER_PAYMENT_REQUIRED: { owner: U, next: ["The review provider returned HTTP 402 (Payment Required). Check the provider balance or choose a model covered by your subscription before retrying."] },
  RATE_LIMITED: { owner: U, next: ["The review service rate-limited the request. Wait for the cooldown, then continue with one bounded attempt."] },
  MODEL_FAILURE: { owner: U, next: ["The review model failed. Check the configured model, then continue with one bounded attempt."] },
  REVIEW_ENGINE_NOT_AVAILABLE: { owner: U, next: ["The review engine stopped before any model activity. Check review-cli, the provider credential and the model id (stderr is in the conductor output dir), then continue with the receipt in this failure as previousAttempt; reviewProbe: true runs one probe."] },
  BUDGET_EXHAUSTED: { owner: A, next: ["The review ran out of its turn, tool-call or time budget. Raise the review budget or narrow the scope, then continue with previousAttempt.", "To continue the review where it stopped instead of restarting it, also set reviewResume: true with empty operations."] },
  LIMIT_EXCEEDED: { owner: A, next: ["The review exceeded a limit. Narrow the change or raise the limit, then continue with previousAttempt.", "If it was still gathering new evidence, set reviewResume: true with empty operations and a higher reviewMaxToolCalls / reviewMaxTurns to continue where it stopped. Limits are cumulative: raise them by the headroom you want."] },
  REVIEW_RESUME_UNAVAILABLE: { owner: A, next: ["The previous review cannot be continued (no resumable checkpoint, or this attempt applies source operations). Nothing was applied; continue with previousAttempt without reviewResume to review again from the start."] },
  SESSION_STALLED: { owner: A, next: ["The review session stalled. Continue with previousAttempt once; if it stalls again, report it."] },
  // Continuation and evidence
  REQUIREMENT_SCOPE_CHANGED: { owner: A, next: ["Scaffold's requirement mapping changed after the review. Continue with previousAttempt (empty operations if the source is already right); the next attempt reviews the current requirements. Never amend a requirement to get past this."] },
  REQUIREMENT_EVIDENCE_INCOMPLETE: { owner: A, next: ["A requirement lacks applicable evidence; message names each requirement, issue and role. Finish or re-run that issue, then rerun the final gate.", "Stale after a corrective issue changed contributors or verifiers: call rebind_requirement_evidence. Stale after a rebase: rewrite_feature_history."] },
  REQUIREMENT_EVIDENCE_CARRY_INCOMPLETE: { owner: A, next: ["The rebase is recorded but carrying requirement evidence onto the rewritten trees did not finish. Repeat the same rewrite_feature_history call; it finds the recorded rewrite and finishes only what is missing."] },
  EVIDENCE_RECOVERY_REQUIRED: { owner: A, next: ["The retained evidence does not match the current state. Use inspect_issue_attempt for the latest receipt; if commits exist that the ledger did not record, run inspect_feature_drift."] },
  CONTINUATION_RECEIPT_STALE: { owner: A, next: ["A newer attempt exists. Use inspect_issue_attempt and continue from its latest reference; consumed attempts are never reset."] },
  CONTINUATION_RECEIPT_MISSING: { owner: A, next: ["The named receipt is not in this feature's ledger. Use inspect_issue_attempt to find the right reference."] },
  CONTINUATION_RECEIPT_MALFORMED: { owner: A, next: ["previousAttempt must be a sha256:<64 hex> ledger reference copied from a result."] },
  CONTINUATION_RECEIPT_INAPPLICABLE: { owner: A, next: ["That receipt cannot be continued from: it already PASSED, or the working tree no longer matches it. If someone changed files since (for example a requested manual removal), call reconcile_external_changes with this receipt as previousAttempt; otherwise use inspect_issue_attempt."] },
  CONTINUATION_BASELINE_MISMATCH: { owner: A, next: ["The branch moved since that attempt. Omit baseRef to continue from the receipt's baseline; if commits were added to the branch, run inspect_feature_drift for the right recovery."] },
  CONTINUATION_TASK_MISMATCH: { owner: A, next: ["The receipt belongs to a different task. Pass the receipt of this task."] },
  // Preconditions
  ISSUE_REQUIRED: { owner: A, next: ["Pass the task binding (featureId, taskId, designRef) of the issue to implement."] },
  TASK_REQUIRED: { owner: A, next: ["A continuation needs the task binding. Pass task with featureId, taskId and designRef."] },
  HEAD_CHANGED: { owner: A, next: ["HEAD moved since the task started; nothing was applied. If someone committed to the branch, run inspect_feature_drift for the right recovery."] },
  WORKTREE_NOT_NORMALIZED: { owner: U, next: ["Make core.autocrlf and .gitattributes match how the files were checked out (check git ls-files --eol), or renormalize the checkout, so a clean tree re-hashes to its commit tree. Nothing was applied; then rerun."] },
  CHECKPOINT_REQUIRED: { owner: A, next: ["The working tree has changes without a continuation receipt. If a prior attempt applied them, inspect_issue_attempt and pass its latest reference as previousAttempt; never discard source."] },
  SCAFFOLD_REVIEW_SCOPE: { owner: U, next: ["Scaffold state would appear in the review diff. Add .scaffold/ to the repository's ignore rules (ask the user first), then retry."] },
  REPOSITORY_CHANGED: { owner: A, next: ["The repository changed while the review ran. Rerun it on a stable tree."] },
  AUTOMATIC_CHECKPOINT_CONTEXT: { owner: A, next: ["The automatic checkpoint needs its context (featureBaseRef, branch, defaultBranch, protectedBranches). Supply it and retry."] },
  // Checkpointing
  CHECKPOINT_BLOCKED: { owner: A, next: ["Inspect Scaffold, the receipt, HEAD and the index. If the receipt PASSED, retry checkpoint_verified_task; never reset or replay blindly."] },
  FINALIZATION_BLOCKED: { owner: A, next: ["Keep the successful receipt and retry checkpoint_verified_task; never reapply operations to recover a failed commit."] },
  COMMIT_GATE_FAILED: { owner: A, next: ["The commit step did not produce a verified receipt. Retry checkpoint_verified_task with the successful implementation receipt."] },
  // Scaffold
  COMMAND_FAILED: { owner: A, next: ["Scaffold refused the operation; message names the rule. Read it, correct the request or state, and retry. Inspect with summary or list before retrying a write."] },
  UNKNOWN_FEATURE: { owner: U, next: ["No open feature has that id. Initialise it with /skill:init-feature, or check the feature id."] },
  INVALID_JSON: { owner: B, next: ["Scaffold returned output that is not JSON. Check the installed Scaffold version; report this."] },
  // Validation and generic
  VALIDATION_BLOCKED: { owner: A, next: ["Feature validation could not run or did not pass. Read message and cause; the recorded history and tasks are unchanged."] },
  INTERNAL_ERROR: { owner: B, next: ["The pipeline raised an unexpected error. Do not retry blindly; report this with cause."] },
  UNSPECIFIED_FAILURE: { owner: A, next: ["The tool returned a failure without a code. Read message; inspect state with summary before retrying."] },
  // Deliberate parked states, not failures
  ISSUE_SUSPENDED: { owner: A, info: true, next: [] },
  ISSUE_RECOVERY_READY: { owner: A, info: true, next: [] },
};

export const describeCode = (code) => FAILURE_CODES[code] ?? FAILURE_CODES.UNSPECIFIED_FAILURE;

// Strings in the source that look like codes but are not: review/attempt statuses, Git state files,
// stage labels and environment keys. A test requires every other UPPER_SNAKE literal to be in the table.
export const NOT_FAILURE_CODES = new Set([
  "NEEDS_DESIGN", "CHANGES_REQUESTED", "REVIEW_COMPLETED",
  "REVERT_HEAD", "MERGE_HEAD", "CHERRY_PICK_HEAD", "BISECT_LOG",
  "PRECHECK_OR_EVIDENCE", "PRECHECK_OR_CONDUCTOR",
  "CONDUCTOR_COMMAND_STDOUT_PATH", "CONDUCTOR_COMMAND_STDERR_PATH",
]);

// What to do when a tool asks for a correction (NEEDS_DESIGN). Task tools continue an
// attempt with previousAttempt; the other tools have no such input, so each gets its own guidance.
const correction = { owner: A, next: ["Call continue_execution with previousAttempt and fresh corrections against the retained tree. Never replay applied operations or reset consumed attempts."] };
export const NEEDS_DESIGN_GUIDANCE = {
  execute_and_review: correction,
  continue_execution: correction,
  validate_feature: { owner: A, next: ["Resolve each finding through a corrective issue (design it, implement it, checkpoint it) without discarding history, then rerun validate_feature."] },
  run_feature_checks: { owner: A, next: ["A project check failed. First rerun it at the feature baseline: a failure that names no changed file and reproduces there is pre-existing, so scope the check away from it and report it instead of fixing unrelated code. Otherwise resolve it through a corrective issue (design it, implement it, checkpoint it) without discarding history, then rerun run_feature_checks."] },
  rewrite_feature_history: { owner: U, next: ["The rebased branch fails its checks or review, and nothing was recorded. The rebase is the user's to fix; report the findings, then rerun rewrite_feature_history once the branch is corrected."] },
  default: { owner: A, next: ["Read the findings in message and cause, correct what they describe, then rerun this tool."] },
};
