# Delivery in Cloud environments

Run one of the following as the account that uses the tools. Both commands
install the interactive pipeline. Neither provisions the daemon or its worker.
Review the [bootstrap](../scripts/cloud-env-setup.sh) before running remote code.

## Codex Cloud

Paste into the Bash setup field for a new environment.

```bash
set -eo pipefail
curl -fsSL https://raw.githubusercontent.com/jared-two-foxes/delivery-pipeline/main/scripts/cloud-env-setup.sh |
  bash -s -- install --codex
```

This links shared skills under `~/.agents/skills` and installs the CLI. Add
`--mcp` to register the delivery server with the Codex CLI. CLI mode leaves
existing MCP registration alone. Invoke `$deliver SA-733` in the target
worktree. See [Codex validation](codex-cloud.md) for CLI and credential checks.

## Claude Code on the web

Use this in an environment with the Claude CLI and user plugin support.

```bash
set -eo pipefail
curl -fsSL https://raw.githubusercontent.com/jared-two-foxes/delivery-pipeline/main/scripts/cloud-env-setup.sh |
  bash -s -- install --claude
```

New installations register the checkout as a local marketplace. Existing
remote marketplaces are refreshed. The installer checks the enabled user
plugin `delivery-pipeline@delivery-pipeline`, its release version, skill and
MCP launcher. It installs Node dependencies in that plugin's cache.
Restart the session to load changes. Use `/delivery-pipeline:deliver SA-733`.
See [Claude Code](claude-code.md) for tool names and approvals.

The installer adds a SessionStart command to the user's Claude settings.
It preserves existing hooks and appends the environment setup to
`CLAUDE_ENV_FILE` when available. Keep the checkout at its installed path.
Make sure the parent Claude process can find Node and `~/.local/bin` for
MCP subprocesses. Shell hooks alone cannot change a running parent's PATH.

## Prerequisites and versions

Use Linux, Bash 4.3+, Git, curl, Node 22 or newer, npm, Python with venv,
a native Rust build toolchain and access to GitHub, Rust and package
registries. Missing Cargo triggers a minimal rustup install. Allow space for
three Rust builds. Configure review credentials at runtime. Never put keys
in the setup script. The doctor checks provider configuration locally.

The [revision manifest](../scripts/cloud-dependencies.lock) pins Scaffold,
Conductor, Executor and Review. For development set `DELIVERY_SCAFFOLD_REV`,
`DELIVERY_CONDUCTOR_REV`, `DELIVERY_EXECUTOR_REV` or `DELIVERY_REVIEW_REV`
to a full lowercase commit SHA on install, update and doctor. Test changed
pins together before committing them. A release that changes Claude plugin
files needs a new package version and `npm run sync:version` to refresh caches.

Optional PostgreSQL 16 uses a localhost-only trust cluster on an isolated
development machine. Set `DELIVERY_SKIP_POSTGRES=1` during setup to disable
it or `DELIVERY_PGDATA` to select a private cluster directory. PostgreSQL
binaries must already be installed. An existing listening server is left
alone. Remove the previous /usr/local/bin/ordna-pg-start hook manually if
it is no longer needed. Existing database directories are never migrated.

## Maintain or resume

Streamed installs use `~/.local/share/delivery-pipeline/checkout`. In an
environment with that directory retained, run these commands as needed
from the target Git worktree. Substitute `--claude` for Claude.

```bash
setup="$HOME/.local/share/delivery-pipeline/checkout/scripts/cloud-env-setup.sh"
bash "$setup" update --codex
bash "$setup" resume --codex
source "$HOME/.local/share/delivery-pipeline/env.sh"
bash "$setup" doctor --codex
```

- Install reuses the managed checkout. Update fast-forwards a clean managed
  main branch and refreshes dependencies. Both skip unchanged pinned tools
  with existing executables. Pass the desired Codex transport when switching.
- Resume restores services and checks the CLI without network installs.
  Source the environment file in each new shell to set the current PATH.
- Doctor checks the pinned installation records, CLI, host registration and
  review credentials. It requires a Git worktree. A missing key can fail
  doctor even when installation succeeded.
- For an existing checkout, run `bash scripts/cloud-env-setup.sh install --codex`
  or `install --claude` directly. Pull that checkout yourself before update.
  Continue using the same checkout to avoid conflicting links. An unrelated
  delivery link or skill is preserved and reported as an error.
- Legacy `--codex` selects MCP, `--codex --cli` selects CLI, and no arguments
  select Claude. The existing `--start-codex-postgres` command is supported.

The shared deliver skill uses `delivery_next` to request one action at a
time. The host handles the session and stops for decisions. Pi's native
`/deliver` remains the entry point for automatic Pi session replacement.
