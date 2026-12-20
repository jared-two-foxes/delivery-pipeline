# Command execution

`executeCommands(plan, adapter)` invokes one adapter once. The caller supplies an
absolute `cwd`, an ordered nonempty `commands` array, a positive `timeoutMs`,
a `timeoutScope`, and optionally an AbortSignal and a replacement environment.
By default children inherit the host environment. Environment values and signals
stay in memory and are excluded from the serialized workflow request.

Each command has a name, program, and string argument array. There is no shell
interpolation. The optional `success_condition` has its own program and arguments.
An adapter that cannot run a condition must reject the plan before starting.

A result contains a status and the ordered prefix of completed command records.
Each record contains name, status, exit_code (integer or null), stdout and stderr.
Only a full pass returns PASSED. FAILED means the command or its evaluator failed.
BLOCKED covers indeterminate execution and policy stops. The first unsuccessful
record ends the list. A pre-aborted plan rejects with CANCELLED. Transport,
protocol and source-guard errors propagate to the coordinator for recovery.
No error automatically resubmits a plan.

| Adapter | Deadline and output | Evidence boundary |
| --- | --- | --- |
| `executeChecks` | Per command. Combined stdout and stderr limited to 64 KiB. Cancellation, timeouts and overflow terminate the subprocess tree and report a problem. | `verification/project-checks.mjs` retains output and timings, applies the meaningful-output rule and awaits the caller's snapshot guard before advancing. |
| `executeWorkflow` | Whole plan. Conductor transport limited to 16 MiB. Cancellation or deadline expiry rejects. Command previews include truncation flags and retained log paths. | Conductor runs the ordered list including evaluators and any final commit command. The raw response reaches the receipt writer before decoding. Full logs remain available to the evaluator and receipt verifier. |

The workflow adapter preserves command identity, arguments and evaluator input.
An evaluator can approve a nonzero exit or refuse a zero exit. The task coordinator
still owns the in-list receipt seal and checks for an existing proof after a lost
response. Never split a task plan into independent subprocess calls or repeat a
commit based on a transport error.
