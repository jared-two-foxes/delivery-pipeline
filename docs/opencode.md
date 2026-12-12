# OpenCode setup and cross-host verification

## Install

Use the same checkout as the other hosts. Install Node.js 22 or later, npm,
Git and the [delivery runtime dependencies](../README.md#install-in-pi). Run
the following from the delivery-pipeline root in a POSIX shell.

```bash
npm ci
mkdir -p "$HOME/.config/opencode"
node scripts/opencode.mjs > "$HOME/.config/opencode/delivery.json"
export OPENCODE_CONFIG="$HOME/.config/opencode/delivery.json"
```

This writes a dedicated configuration file. If you already use OPENCODE_CONFIG,
merge the generated `mcp.delivery` entry and `skills.paths` path into that file
instead. Keep just one registration and one copy of each skill. The generator
prints absolute paths to the current Node binary, `mcp/start.mjs` and `skills/`.
It does not change your configuration itself. Repeat after moving the checkout
or changing Node installations. After updates run `npm ci` and restart OpenCode.

Start OpenCode **in the target worktree** with the same environment:

```bash
cd /path/to/target-worktree
git rev-parse --show-toplevel
opencode mcp list
opencode debug skill
opencode
```

Expect one connected `delivery` server and 11 delivery skills alongside any
built-ins. The local command inherits OpenCode's directory and clears
`CLAUDE_PROJECT_DIR` in the server only, so a parent Claude session cannot
redirect writes. The MCP timeout is 3,600,000 ms to accommodate long checks.
If a server cannot connect, run `node /path/to/delivery-pipeline/mcp/start.mjs --check`.
Check runtime credentials separately using [the review preflight](codex-cloud.md).

For a read-only smoke check, ask OpenCode to load `retro` and use
`delivery_scaffold_tasks` with operation `summary` on an existing feature.
Check the returned feature against the intended repository before authorising
changes. Start a new session in the correct directory if it is wrong. No edit
hooks, shell interception or additional plugin are required.

## Compatibility matrix

The BOT-94 trial used the same feature F in four isolated Git repositories.
Each changed `source.txt` from `before` to `after`, checked the exact output,
recorded one successful attempt and produced the same Git tree
`2f514232224e281cf77f52b0bf3e07e8d6934b46`. Each row shows a different
temporary repository's checkpoint and receipt prefix. They are not PR commits.

| Host | Interface | Approval | Review evidence | Recovery after restart | Checkpoint |
|---|---|---|---|---|---|
| OpenCode 1.19.6 | Local STDIO, 22 tools | Recorded | Fixture, receipt `4267b073` | Completed, matching HEAD | `27a773da` |
| Pi 1.10.0 | Extension STDIO, 22 tools | Recorded | Fixture, receipt `af84d2a3` | Completed, matching HEAD | `5b559aaa` |
| Claude Code 2.1.346 | Plugin STDIO, 22 tools | Recorded | Fixture, receipt `12bb56f3` | Completed, matching HEAD | `e1e68ed0` |
| Hosted Codex shell | Delivery CLI, 22 tools | Recorded | Fixture, receipt `e3493fdf` | Fresh process, matching HEAD | `2343675f` |

The three interactive clients received scripted tool requests from a local
test endpoint. Each exposed the delivery tools to the endpoint and returned
the saved checkpoint through a new client process. The hosted run used shell
commands directly. All four used real Git and Scaffold, synthetic approval and
fixture Conductor, Executor and reviewer processes. These results verify wiring,
state persistence and evidence binding. They do not establish independent model
judgement, interruption recovery mid-write, or persistence across separate
hosted containers. For live provider checks see [the hosted trial](codex-cloud.md).

## Repeat the transport tests

With Scaffold on PATH, run from the pipeline checkout on Linux or macOS:

```bash
node --test tests/mcp/cross-host.test.mjs tests/cli/cloud.test.mjs
```

The default tests require no provider credentials. They use the common scenario
in `tests/helpers/host-trial.mjs`. The SDK launches each host's actual server
configuration, verifies the complete tool inventory and reconnects after
approval and after commit. The CLI starts a new process for each request.
The tests compare instance IDs, approval scope, receipt and review links,
commit parent, result tree, file contents and clean Git status. These automated
tests exercise the transport declarations independently of installed host apps.

## Adapter decision

Keep OpenCode on STDIO. The existing server exposes the complete tool set,
selects the correct worktree and retains the same checkpoint evidence. A native
adapter would add schema translation, cancellation and error handling to maintain.
Reconsider if a measured startup cost, timeout or missing host feature prevents
a real delivery. No such limitation appeared in the sample.
