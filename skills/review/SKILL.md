---
name: review
description: Review changes through review_changes or explain the review CLI and its structured verdicts.
---

# Review existing changes

Use the native `review_changes` tool in Research mode when the user asks to
review existing changes. Loading this skill does not enter Design mode or
authorize implementation. Do not invoke `review-cli` through Bash; the CLI
[reference and examples](references/cli.md) describe the binary, not additional permissions.
If the native tool is unavailable, report the limitation rather than falling
back to shell execution or using Conductor with a fabricated operations list.

Supply an explicit `baseRef`, optional committed `headRef` (omitted or
`:working` means the working tree), and plain-text `requirements` describing
the review scope and edge cases. No ticket is required. For PR-style review,
use the merge-base SHA and a locally available head ref; do not fetch/checkout
or publish findings. `:staged` and `:empty` remain CLI-only targets here.

The native default model is `opencode/gpt-6.1-sol`, overridden by `REVIEW_MODEL`
and then an explicit `model`. Defaults are 180 seconds and 20 turns, with
`wallClockBudgetSecs` and `maxTurns` overrides. Optional `maxCostUsd`,
`maxToolCalls`, `maxRepeatedActions` and `maxCompletionAttempts` are forwarded
when supplied. See `../../src/tools/review/README.md` for ranges, deployment,
credentials and safety limitations. The extension is self-contained and
requires `review-cli` on PATH or an explicit `REVIEW_CLI_BIN`.

Report `CHANGES_REQUESTED` with each blocking finding, its location, impact and suggested correction.
Interpret `APPROVED` as semantic approval only, not proof of successful tests.
Report blocking findings separately from suggestions; never apply fixes as
part of review. `ERROR` and `INDETERMINATE` never approve a change or trigger
automatic retries. Route requested fixes through authorized delivery.

Read the [CLI reference](references/cli.md) only for flags, request versions,
result fields, exit codes, tool limits or provider configuration. For ticket
criteria and explicitly requested PR feedback use `ticket-review`.
