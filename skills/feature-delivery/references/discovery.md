# Discovery and reconciliation

For engine assignments, report the discovery and return control at the assigned
boundary. The steps below describe the standalone sequence across assignments.
Request authorization for any new material commitment before recording it.

Straightforward corrections remain attempts on the same issue. Missing prerequisites,
oversized remaining work and review findings within the approved direction return
the affected scope to Design without asking again. Stop the active loop and use
`suspend_issue` with the latest receipt, original baseline, branch/protection scope,
reason and reconciliation reference. It preserves tracked/staged/untracked source,
receipts, findings and attempts before parking work. Without any attempt, clean
zero-attempt suspension is supported. Inspect DESIGN and suspensionRef.

Design/decompose the new issues, `design-finish`, implement/checkpoint prerequisites,
then `resume_issue`. Inspect READY, handoffRef, consumed count and returned resume
fields. READY is not PASSED. Start the same issue and author fresh input.
After a consumed attempt, pass `resume.previousAttempt` to `continue_execution`.
After zero attempts, call `execute_and_review` with the first check plan and no
receipt fields. Delivery binds the restored handoff automatically. Three consumed attempts mean the next is four.
Never reset the issue, weaken criteria/findings or blindly replay old operations.
Conflicts, stale state or exhausted budgets block with saved work retained.
Without unfinished work use `design-reopen` directly. Completed nodes remain intact;
a failed final check becomes a dependent corrective issue in the same graph.

Stop and ask when the work requires changing approved objectives, externally
visible behaviour, explicit constraints or other material commitments, or when a
necessary decision cannot be inferred. Explain the departure before seeking revised
overall direction approval. Ordinary algorithms, internal boundaries, test selection
and corrections that satisfy the approved direction are delegated decisions.
Original ticket criteria must block rather than weaken them when incompatible work
is discovered. Do not fabricate revised evidence or replace an active feature.

If a clean user commit lands after authorization but before any task starts, or Git no longer matches the feature boundary, run `inspect_feature_drift`; for clean user commits between tasks it directs you to `adopt_foreign_commits`, which needs the user's explicit approval of the exact recorded head and new head and is not rebase recovery. Never edit Scaffold or recreate the feature to bypass a baseline mismatch.

For a user-performed rebase use `rewrite_feature_history` between tasks; if a task is active, `suspend_issue` it first and
`resume_issue` it afterwards. Preserve original receipts, baseline, criteria and budget. The retained feature authority covers
verification/recovery, not performing a rebase or arbitrary history rewriting. See src/tools/execute-and-review/docs/rebase.md for exact inputs.
A recorded rewrite also carries requirement evidence onto the rewritten checkpoint trees. If it reports
`REQUIREMENT_EVIDENCE_CARRY_INCOMPLETE`, repeat the same reconciliation to finish it.
