# Execute and Review retry policy

Apply these rules after inspecting the failed attempt and before submitting a
correction. The native extension enforces the retry gates using retained
evidence. Continue an allowed, in-scope correction under the existing direction
approval.

## Attempt history and progress

Honor host retry and recovery limits. A retained receipt alone cannot authorize a retry. Preserve the baseline, criteria,
findings, and consumed attempts across retries and authenticated handoffs.
Resuming after three attempts makes the next run attempt four.

Repeated equivalent substantive failures, a stationary tree and failure scope,
or cycling source states can return `DIAGNOSIS_REQUIRED`. Three equivalent
failures are enough to trigger the gate. Compile → test → new review findings
can demonstrate progress. Changing wording, check labels, or unrelated files
provides no evidence of progress.

When the tool requests diagnosis, use the returned signature in a `diagnose`
context update with a concrete explanation and a changed correction, check
repair, or revised design. The extension allows one such probe per signature.
Use the returned evidence to report a blocker if the diagnosis remains unresolved.

## Pre-existing failures

See [baseline evidence and check repair](checks.md#pre-existing-failures)
before classifying a failure as pre-existing. Preserve the approved coverage.

## Infrastructure and resource pauses

- On `INFRASTRUCTURE_PAUSED`, preserve source and evidence and repair the service
  or local configuration. A measured executable or credential-file repair can
  permit continuation. Transient network and provider failures allow a bounded
  caller-driven probe after five minutes.
- On `RESOURCE_PAUSED`, preserve the prior evidence and revise the applicable
  workflow deadline before resuming.

Stop for unavailable prerequisites and unresolved source or index drift.
Preserve the tree and report the blocker with retained evidence. Task execution
requires passing checks on the exact tree before a checkpoint. An independent
feature review may follow completion.
