# delivery-pipeline

Pi commands operate on the same [Scaffold](https://github.com/jared-two-foxes/scaffold) feature and retain its history.

| Command | Result |
| --- | --- |
| `/implement-next SA-733` | Implement one issue, run targeted checks and commit the tested tree. |
| `/implement SA-733` | Repeat for the feature and run full project checks. A checked feature can stand on its own. |
| `/review SA-733` | Independently review the checked baseline through HEAD and record findings without applying corrections. |
| `/delivery SA-733` (alias `/deliver`) | Implement, review and group blocking findings into corrective work. Repeat until approval or a stop. |

Update Scaffold alongside this extension for `scaffold internal review-record`. Task tools retain their existing names, including `execute_and_review`, and now record checks-only evidence. The independent assessment has its own receipt, linked to the exact validation, design, branch and commits. Changes make an older assessment outdated. Review does not grant user sign-off or publishing authority.

Delivery counts each assessment and corrective design session against the action limit. Correction batches use the policy retry limit (default three without a policy). Inconclusive reviews stop the loop. Review settings use the existing feature model and escalation environment. See the [workflow](docs/workflow-overview.md) for manual skills and [architecture](docs/architecture.md) for ownership.

The [Delivery Engine](docs/delivery-engine.md) derives the next action from
existing state. Use `delivery_next` in MCP or run
`echo '{"featureId":"SA-733"}' | delivery call delivery_next --stdin`.
Inspection never starts an issue or grants publication approval. Add
`"includeSession":true` to request the instructions for one eligible session.

Use `/deliver SA-733 --metrics` or `/implement-next SA-733 --metrics` in Pi
to see [per-run timings and counts](docs/delivery-engine.md#session-metrics).

Pi dispatches up to 20 actions by default, including recovery
and final checks. Use `--max=N` to change the limit or `--all` to remove it.
Use `/implement-next SA-733` for a single eligible implementation issue.

Set [DELIVERY_POLICY](docs/delivery-engine.md#delivery-policy) before starting Pi
to run final checks and recover checkpoints without opening extra agent sessions.

It runs across hosts from one set of tool definitions:

| Host | How | Read |
|---|---|---|
| **Shell** | Node CLI | [CLI usage](#run-delivery-from-the-shell) |
| **Pi** | Install as a Pi package | below |
| **OpenCode** | Generated local STDIO config and shared skills | [Setup and compatibility](docs/opencode.md) |
| **Claude Code** | Plugin: MCP server and skills | [`docs/claude-code.md`](docs/claude-code.md) |
| **Codex CLI** | Skills-only plugin with a separate runtime | [Install and upgrade](docs/packaging.md) |
| **Codex Cloud** | CLI or MCP with shared skills | [Setup](#set-up-codex-cloud) |
| **Any MCP host** (e.g. VS Code) | stdio MCP server | [`mcp/README.md`](mcp/README.md) |

See [Shared skills and releases](docs/packaging.md) for installation, transport selection, upgrades and version checks.

## Install in Pi

```sh
pi install git:github.com/jared-two-foxes/delivery-pipeline
```

Pi clones the repository and installs its dependencies. The package provides the delivery extensions, the
skills (`/skill:init-feature`, `/skill:feature-delivery`, `/skill:implement-task`, `/skill:design`, ...) and the
`delivery-prompt` extension, which adds the host safeguards (`pi/delivery-prompt/delivery-rules.md`) to Pi's system prompt.
They are added as an extra section, so they combine with Pi's default prompt and with your own
`SYSTEM.md` / `APPEND_SYSTEM.md` rather than replacing them. Your personal policy (for example Git and GitHub
publishing rules and communication style) belongs in your own `APPEND_SYSTEM.md`.

External tools must be on `PATH`: `scaffold`, `conductor` (v2), `executor` and `review-cli`
(or set `CONDUCTOR_BIN`, `EXECUTOR_BIN`, `REVIEW_CLI_BIN`).

### Signed checkpoint commits

Verified-task checkpoints are created with `git commit-tree`, which ignores `commit.gpgsign`, so they are
unsigned and GitHub shows them as "Unverified". Set `PI_DELIVERY_SIGN_COMMITS=1` in the MCP server's
environment to sign them with the repository's git signing config (`user.signingkey`, `gpg.format`,
`gpg.ssh.program`). The signing key's email must match a verified email on your GitHub account, and the
key must be registered as a signing key there. Only the checkpoint commit on the feature branch is signed;
internal recovery snapshot refs are not. If signing fails (missing key, agent unavailable), the checkpoint
fails rather than falling back to an unsigned commit. Unset by default.

## Set up Codex Cloud

For a standalone install in **Codex Cloud or Claude Code on the web**, see
[Cloud installation and updates](docs/cloud-install.md). Use `$deliver SA-733`
in Codex or `/delivery-pipeline:deliver SA-733` in Claude Code.

From a stable delivery-pipeline checkout, run this as the task user during setup:

```bash
bash scripts/cloud-env-setup.sh --codex --cli
```

This installs the CLI and links skills without registering MCP. For existing MCP
deployments, `--codex` still registers the delivery server. In a new shell in your
target repository run:

```bash
source "$HOME/.local/share/delivery-pipeline/env.sh"
delivery doctor --review
```

See [Cloud setup and validation](docs/codex-cloud.md) for runtime credentials,
explicit skill paths, the live review test and checkpoint resume checks.
For optional PostgreSQL 16 on resume, run
`bash scripts/cloud-env-setup.sh --start-codex-postgres` from this checkout.

## Install in other agents

```sh
npx skills@latest add jared-two-foxes/delivery-pipeline -a <agent>   # omit -a to choose
```

This copies only the skills. Configure the delivery tools through MCP or provide the
[delivery CLI](#run-delivery-from-the-shell) for shell-based workflows.
Update with `npx skills@latest update`.

## Run delivery from the shell

Run `npm ci` at the delivery-pipeline root, then add its `cli/` directory to your
`PATH` or invoke `node /absolute/path/to/delivery-pipeline/cli/delivery`.
Run commands in the target worktree. Both the CLI and MCP honour a non-empty
`CLAUDE_PROJECT_DIR` first. Unset it when switching to another worktree.
Relative input file paths are resolved from the shell's working directory.

```sh
delivery doctor
delivery tools
delivery schema scaffold_tasks
echo '{"operation":"list","feature_id":"F"}' | delivery call scaffold_tasks --stdin
delivery call scaffold_tasks --input request.json
```

Each command prints one JSON document. `tools` returns a `tools` array with names,
descriptions and input schemas. `schema` returns the named tool's JSON Schema.
Supply one JSON argument object to `call`, using exactly one input option.
Calls return the same `content` and `isError` as MCP plus `details` when supplied by
the tool. Use the exit status before reading the result. Usage and startup errors
have an `error` field. No MCP server is needed.

`doctor` reports Node version, working directory, Git worktree, tool count and
executable paths for Git, Scaffold, Conductor, Executor and review-cli. It respects
`CONDUCTOR_BIN`, `EXECUTOR_BIN` and `REVIEW_CLI_BIN`. Add `--review [MODEL]` to also check
for provider credential variables without exposing their values. Neither mode tests
network access, key validity or version compatibility.

| Exit | Meaning |
|---|---|
| 0 | Successful command |
| 1 | Unavailable dependency, failed diagnostic, unknown tool in a call, schema rejection or execution failure |
| 2 | Invalid command syntax, unknown schema name, unreadable input or malformed JSON |
| 130 / 143 | SIGINT / SIGTERM received. Cancellation is cooperative. Inspect persisted state before retrying a mutation. |

## Develop

```sh
npm ci
npm test
```

### Layout

| Path | Contents |
|---|---|
| `src/lib/` | Host-neutral libraries: contracts, verification, evidence, Git, and the host adapters |
| `src/tools/` | The delivery tools: host-neutral definitions (`tools.mjs`) and the workflows behind them, shared by every host |
| `pi/` | Pi only: the `index.ts` that registers each tool area, plus the Pi-specific extensions (`delivery-prompt`, `delivery-mcp`, `conductor`, `implement-next`, `plan`, `linear`) |
| `cli/` | Shell commands for the same delivery tools |
| `mcp/` | The MCP server that serves `src/tools/` to any MCP host, Pi included |
| `skills/` | The skills, shared by every host |
| `docs/` | Architecture and design documents |
| `tests/` | Tests, grouped by area |

Dependencies point one way: `src/lib` imports nothing from `src/tools` or `pi`, and `src/tools` imports nothing from `pi`.

### Editing skills

Keep routine decisions in the skill and move exceptional procedures to linked
Markdown files inside its `references/` directory. Run
`node scripts/prompt-size.mjs origin/main` to compare entry points against
the base branch. CI reports the same word counts against the first parent.
Each row measures one file, excluding linked references and tool schemas.
These counts do not estimate tokens or total session cost.

`skills/` is the only source. Claude Code, Pi and `npx skills add` read it directly.
The Codex build copies it into an isolated marketplace. Rebuild with `npm run package:codex`
after changes. Commit the sources only. To keep one text valid for every host:

- Refer to another skill by name: ``the `implement-task` skill``. Do not write `/skill:implement-task` or
  `/delivery-pipeline:implement-task`.
- Refer to tools by bare name: `execute_and_review`. Do not write Claude Code's
  `mcp__plugin_delivery-pipeline_delivery__` prefix.
- Say "the agent", not "Pi" or "Claude".
- Put host-specific instructions in `pi/*/README.md` (Pi) or `docs/claude-code.md` (Claude Code), not in a
  skill.

(`docs/workflow-overview.md`, `pi/delivery-prompt/delivery-rules.md` and the extension READMEs are Pi documentation and may use `/skill:`.)

Claude Code resolves the bare names against the tool list it is shown, and a skill name to the plugin's
`delivery-pipeline:<skill>`. After changing how a skill refers to a skill or tool, check it in a live session with
`claude --plugin-dir /path/to/delivery-pipeline`.

The pipeline calls Scaffold's grouped CLI (`scaffold feature list`, `scaffold issue start`, ...), so it needs a
Scaffold that has the `feature`, `design`, `issue` and `internal` command groups.

Tests that drive the real Scaffold CLI need it installed (CI checks out `jared-two-foxes/scaffold`; set
`SCAFFOLD_SOURCE` to a checkout). Without it those tests fail or skip; the rest run standalone.

## Licence

MIT; see [`LICENSE`](LICENSE).

### Verification ledger compatibility

Install Scaffold with BOT-180 support before upgrading the pipeline. Attempt
records now identify delivery-pipeline as the issuer, independently of the
command runner. The pipeline authenticates the underlying task receipt and
matches its instance, design, attempt number, base and tree at checkpoint and
final validation. Historical attempts without an issuer retain their original
completion metadata. No history rewrite is needed.

Feature validation declares its check names and review requirement to Scaffold
at the start. Pi and MCP result schemas stay unchanged. The pipeline verifies
retained results before sign-off even when the user has switched branches.
These checks assume a trusted local receipt writer. Content hashes detect
changed artifacts but cannot authenticate someone able to replace the entire
local ledger and its artifacts.
