# Pi standalone review

This native extension registers `review_changes`, independently of Conductor.
Use `/skill:review` in Research mode to review existing commits, local PR refs,
or working-tree changes. It neither applies fixes nor runs builds or tests.
Implementation still uses Design and `execute_and_review`; standalone approval
is not evidence of passing tests and cannot replace Conductor verification.

`src/lib/review/client.mjs` provides the request, command, and verdict contract used by both
`review_changes` and the review stage in `execute_and_review`.

## Installation

Installed with the rest of the package (see the root `README.md`).

Install the standalone binary separately:

```sh
cargo install --git https://github.com/jared-two-foxes/review --locked review-cli
```

The binary must be on Pi's PATH, or set `REVIEW_CLI_BIN` to its executable path.
Use a current binary supporting the optional limit flags. Provider credentials
are inherited from the environment; an absent `OPENCODE_API_KEY` falls back to
`~/.secrets/opencode-key`, without changing the parent process environment.
Credentials and temporary request contents are not returned in tool results.

## Requests

```json
{
  "baseRef": "HEAD~1",
  "headRef": "HEAD",
  "requirements": "Review correctness, security and regressions in the last commit."
}
```

Omit `headRef` (or use `:working`) for uncommitted changes, including non-ignored
untracked files. `repository` defaults to the session repository. Both commit
refs are resolved to fixed SHAs; `:staged` and `:empty` are not exposed here.
For PR-style changes use an explicit merge-base SHA as `baseRef` and an already
available local PR/branch ref as `headRef`. The tool does not fetch, checkout,
stage, commit, push or publish a review.

`model` overrides `REVIEW_MODEL`, then defaults to `opencode/gpt-6.1-sol`.
Defaults are 180 seconds and 20 turns; `wallClockBudgetSecs` (1-600) and
`maxTurns` (1-100) override them. Optional `maxCostUsd` (finite, nonnegative),
`maxToolCalls` (1-10000), `maxRepeatedActions` (1-100) and
`maxCompletionAttempts` (1-100) are forwarded only when supplied. Omitted
optional limits retain the review engine defaults.

## Model escalation

By default a run is attempted once. Supply `escalationModels` (up to 5, weakest
first) or set `REVIEW_ESCALATION_MODELS` (comma-separated) to retry with a
stronger model after a model failure, stall, turn/tool limit, budget stop without
a dollar cap, or malformed review output on an unchanged tree. Timeouts, output
limits, unknown stop reasons and provider failures stop the chain. Duplicate
models are skipped. Each attempt gets the full budgets. A completed
`APPROVED`/`CHANGES_REQUESTED` verdict is never re-run, and cancellation, a
missing binary, repository changes and cleanup failures are never escalated.
The final result carries `attempts` (`model`, `status`, `reason` per run) and
`model` is the one that produced it; if every model fails, the last result
(still never an approval) is returned.

## Safety and results

The adapter uses shell-free subprocesses, a deadline and a 4 MiB output cap.
Request files are created outside the repository and removed on success or
failure. It validates verdict/exit-code agreement and finding shapes, and checks
HEAD, staged/working changes and non-ignored untracked contents before and after
all reviews, even committed-target reviews. It does not provide an OS sandbox,
monitor ignored files, or detect transient changes restored before the final check.

`APPROVED` and `CHANGES_REQUESTED` require `REVIEW_COMPLETED`; blocking findings
and suggestions remain separate. `INDETERMINATE` and `ERROR` never approve a
change. Missing tools, invalid results, cancellation, timeout, excessive output,
repository changes and cleanup failures are surfaced without applying fixes.
Tests use a fake reviewer and require no provider credentials or model calls.

## Size-based starting model and telemetry

A cheap model that needs many turns to converge on a large change can cost more than a stronger one
that converges quickly. Routing is on by default: changes of 400+ lines or 8+ files start on `opencode/gpt-6.2-sol`, and 1500+
lines or 60 KB of requirements start on `opencode/gpt-6.2-astra`. `REVIEW_MODEL_ROUTES` replaces these
defaults (`[]` turns routing off). It is a JSON array ordered weakest to strongest; the last route with
any threshold met wins:

```sh
export REVIEW_MODEL_ROUTES='[{"model":"opencode/gpt-6.2-sol","minLines":400,"minFiles":8},
                             {"model":"opencode/gpt-6.2-astra","minLines":1500,"minRequirementsBytes":60000}]'
```

Thresholds are `minFiles`, `minLines` (added plus deleted, base to head) and `minRequirementsBytes`
(a proxy for how many obligations the review must check). Precedence: explicit `model`, then a
matching route, then `REVIEW_MODEL`, then the default. Untracked files count as whole files, not lines.
A route matching a model in `escalationModels` continues the chain after that model. An invalid value
fails the review with `INVALID_CONFIGURATION` and is never escalated. `execute_and_review` applies the
same routes when an attempt has no `reviewModel`; the chosen model is retained like any other.

Every review run appends one line to `~/.delivery-pipeline/review-telemetry.jsonl` (model, status,
reason, duration, files, lines, requirements bytes, numeric usage fields, and whether it was routed;
no source, requirements text, findings or credentials). `REVIEW_TELEMETRY=off` disables it and
`REVIEW_TELEMETRY_PATH` moves it; it is skipped under `node --test` unless the path is set. Tune the
thresholds from your own data:

```sh
node scripts/review-telemetry-summary.mjs
```
