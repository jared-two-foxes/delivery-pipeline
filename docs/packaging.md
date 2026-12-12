# Shared skills and releases

Edit `skills/<name>/SKILL.md` once. OpenCode, Pi and Claude Code load these files from the
checkout. The Codex build copies them unchanged into a local marketplace with
their documentation and references. No host needs a delivery edit hook.

| Host | Invoke a read-only retrospective | Tool access |
|---|---|---|
| Codex CLI | `$delivery-pipeline:retro` | Existing delivery MCP tools or the shell CLI |
| Claude Code | `/delivery-pipeline:retro` | Server declared in `.claude-plugin/plugin.json` |
| [OpenCode](opencode.md) | Ask to load the `retro` skill | Generated local STDIO configuration |
| Pi | `/skill:retro` | Server registered by `pi/delivery-mcp` |

Use one skill installation per host. Avoid adding a standalone skill directory
alongside the same plugin, or manually registering a second delivery server.
The CLI and MCP expose the same tools. Use the installed interface consistently
for each attempt, including recovery. Never retry an interrupted mutation over
a different interface without checking the ledger.

## Codex CLI

From a clean checkout with Node.js 22 or later and npm:

```bash
npm ci
npm run package:codex
codex plugin marketplace add "$PWD/dist/codex"
codex plugin add delivery-pipeline@delivery-tools
export PATH="$PWD/cli:$PATH"
```

Keep the checkout at this path. The build replaces `dist/codex/`, which contains
the marketplace index and a portable plugin at `plugins/delivery-pipeline/`.
Only skills and reference material are installed. The package does not register
MCP, install binaries or include the Claude manifest. Keep the CLI on the PATH
of the shell launching Codex, or use one previously configured delivery MCP server.
Install Scaffold, Conductor, Executor and review-cli separately as described in
the [README](../README.md). In the target worktree, run `delivery doctor`,
`delivery tools` and `delivery schema scaffold_tasks`. Start a new Codex session
and select `$delivery-pipeline:retro` in a repository with delivery history.

To upgrade at the same path, update the checkout, rerun `npm ci` and
`npm run package:codex`, then refresh the installed copy and restart Codex:

```bash
codex plugin remove delivery-pipeline@delivery-tools
codex plugin add delivery-pipeline@delivery-tools
```

## Hosted Codex

Use the [CLI-only setup](codex-cloud.md) in a fresh hosted environment. This
path links skills directly and does not require marketplace support or a Codex
binary. Skip local plugin installation there. If automatic discovery fails,
read the linked SKILL.md explicitly. After an upgrade rebuild the environment
at the same checkout path. A local plugin install does not provision a hosted
session. The hosted trial verified CLI execution and ledger reads in fresh
shells with a fixture reviewer. It did not verify live provider approval,
automatic hosted skill discovery or persistence across separate hosted sessions.

## Claude Code and Pi

For [Claude Code](claude-code.md), run `npm ci` and `claude plugin validate .`
at the checkout root. Launch `claude --plugin-dir /absolute/path/to/delivery-pipeline`
from the target project. Update the checkout, repeat installation and validation,
then relaunch to upgrade.

For Pi use `pi install /absolute/path/to/delivery-pipeline` after `npm ci`, or the
[Git installation](../README.md#install-in-pi). For a local upgrade refresh the
checkout, run `npm ci` and reload Pi. For Git installations use
`pi update git:github.com/jared-two-foxes/delivery-pipeline`. Pi provides its own
TypeBox peer. Standalone CLI and MCP processes use the pinned `delivery-typebox`
npm alias to avoid shadowing that peer.

## Release checks

The root `package.json` version identifies the Pi package, MCP runtime and
generated Codex manifest. For a release, change that version, then run:

```bash
npm run sync:version
npm run package:codex
node --test tests/packaging/*.test.mjs tests/mcp/*.test.mjs tests/cli/*.test.mjs
```

Commit the root and MCP package metadata, lockfile and Claude plugin manifest
together. The build refuses inconsistent versions. The tests also compare
the packaged skill files and check that their relative Markdown links resolve.
CLI integration tests require Scaffold on PATH.

## Host verification

The clean-install trial used Codex CLI 0.172.0-alpha.2, Claude Code 2.1.346
and Pi 1.10.0. Each reported all 11 skills. Codex reinstallation preserved
the skill contents and enabled names. Local request capture confirmed Claude
Code and Pi expanded the retrospective instructions before inference. No model
response was generated. The nested Codex sandbox could not launch a model turn,
so Codex invocation still needs a check outside that sandbox.
