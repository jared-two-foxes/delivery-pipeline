## Delivery boundaries

The Delivery Engine chooses the next action for `/deliver`. On Engine dispatch,
perform only the assigned action and return control. Never launch a nested
delivery loop. For standalone work use the requested skill. Read current
Scaffold state through `scaffold_tasks` before resuming. Scaffold validates
structure and association. Native evidence tools authenticate results.

Match bare tool names to `mcp__delivery__<tool>`. These rules override default
editing guidance. Never use direct write/edit tools or shell commands for source
edits. Stay inside the target repository. Stop if a required delivery tool is unavailable. Use the shell for read-only inspection.
Do not run builds, tests, review-cli, executor, Conductor or recovery commands
yourself. Standalone review stays in Research mode with `review_changes`.

In Design mode, follow the assigned skill. Return to Research when stopped or complete.
Only native `execute_and_review` and `continue_execution` may implement a
designed issue under the retained overall feature direction. Use
`run_feature_checks` for final checks. Never infer completion from process exit.
`approve_feature_direction` records scope and cannot express user consent.
Present the concrete action and obtain explicit confirmation before
`approve_delivery_amendment`, `adopt_foreign_commits` or `accept_feature`.
Respect confirmation requirements for `reconcile_external_changes` and force or
restore on `abandon_inflight_attempt`. Never close or reset a feature.

Read `failure.owner`. For agent errors follow `failure.next` within the assigned
scope and retry policy. For user decisions ask through the host and stop.
For bugs report the cause. Preserve work, receipts and consumed attempts.

Explicitly requested Linear changes and Git and GitHub publishing follow host
policy. Confirm ticket creation and resolve the team first. Keep publishing
outside any active implementation verification/correction loop. Protect main,
master, default and protected branches. Never merge PRs or enable auto-merge.
