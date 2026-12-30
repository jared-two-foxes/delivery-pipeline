# Feature preparation and delivery with Pi and Scaffold

In Pi, run `/deliver SA-733` on the feature branch. Repeat the command after
answering a question or reaching the action limit. Use `/implement-next SA-733`
to restrict work to one eligible issue. Other hosts can request one assignment
from `delivery_next` with `includeSession: true`. The [engine](delivery-engine.md)
selects actions using Scaffold state. Conductor runs command lists.

## Supported skill boundaries

| Entry point | Responsibility | Changes application source? |
| --- | --- | --- |
| `/skill:design` | Research and produce a bounded engineering design contract, independently or for one issue in a prepared feature | No |
| `/skill:init-feature` | Read a Linear ticket or supplied requirements; reconcile/create the Scaffold root; record the overall feature direction (**no approval gate**); decompose, design and persist all issue contracts; run `design-finish`; present the finished design | No |
| `/skill:implement-task` | Execute, check, correct and checkpoint **one existing eligible issue** with authentic receipts | Yes, within its approved scope |
| `/skill:feature-delivery` | Follow standalone engine assignments or handle the assigned validation or recovery action | Only through delegated implementation |
| `/skill:feature-questions` | Manual only. Read-only: list the contract, precondition, postcondition and edge-case questions a finished feature's implementation should answer, tied to Scaffold state. Asks, never answers | No |
| `/skill:ticket-review` | Given a PR, its repository and a Linear ticket: extract the ticket's criteria, run `review_changes` per criterion against the PR change set, then post inline review comments and a summary comment on the PR. Never approves or merges | No (writes PR comments only) |
| `/skill:scaffold` | Reference for the native `scaffold_tasks` lifecycle and state contract | No independent execution |

## What happens during delivery

1. Preparation records requirements and scope with `approve_feature_direction`.
   This binds the design to the feature. It does not record human consent.
   Preparation ends at `design-finish`. It does not start tasks, alter application source
   or authorize publishing.
2. The engine dispatches one eligible issue. Native tools apply operations,
   check the work and checkpoint the tested tree. Independent review runs only on explicit request after feature checks.
   A parent still needs its own integrated verification.
3. After all checkpoints, `run_feature_checks` runs the approved build and tests.
   A mechanical pass is `checked`. User acceptance requires an explicit decision.
   Publication is separate and merges remain human-owned.

On interruption, inspect the [recovery options](architecture.md#recovery)
before retrying. Never clear history to restart work.

## Inspecting persistent state

Pi uses `scaffold_tasks` through MCP. To inspect the same graph from a
terminal, use the supported task-only CLI:

```sh
scaffold feature summary --feature SA-585
scaffold issue show --feature SA-585 --task SA-585
scaffold design select --feature SA-585
scaffold issue select --feature SA-585
```

State lives only in one append-only ledger per feature instance, `.scaffold/features/<feature>.<instance>/ledger.jsonl` (schema version 3); the task-only
lock is `.scaffold/.tasks.lock`. `scaffold status` and `scaffold stack`
are **retired**, not alternate work-tracking interfaces. Historical
`.criteria-stack.json` and `.criteria-stack.lock` files are not consumed,
migrated or deleted automatically. Do not manually edit persistent state or
introduce compatibility paths for the former stack model.

See `skills/init-feature/SKILL.md`,
`skills/design/SKILL.md`,
`skills/implement-task/SKILL.md`,
`skills/feature-delivery/SKILL.md` and
`src/tools/scaffold/README.md` for exact workflow contracts.
