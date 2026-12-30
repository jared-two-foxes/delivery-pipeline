# CLI-only delivery in Codex Cloud

## Provision the environment

For a standalone install see the Cloud installation section in the repository README.
Invoke `$deliver SA-733` to prepare or resume through the delivery engine.

For a local installation, mount the delivery-pipeline checkout at a stable absolute path. As the task user,
run the following in the **setup** phase from that checkout.

```bash
bash scripts/cloud-env-setup.sh --codex --cli
```

This installs the CLI, Scaffold, Conductor, Executor and review-cli, and links skills
under `~/.agents/skills`. No Codex binary or MCP registration is required. This leaves
existing MCP settings alone. Use a fresh environment without a registered delivery
server for the CLI trial. The legacy `--codex` and explicit `--codex --mcp` modes also
register the server. Keep the checkout mounted on resume. Setup needs Git, Node.js,
npm, Python with venv, a native Rust build toolchain and access to the Git repositories
and package registries. It installs rustup if needed. Set `DELIVERY_SKIP_POSTGRES=1` to skip optional PostgreSQL 16 setup.

## Use the CLI from a skill

In each new shell in the target worktree, run the following. Verify that the reported
worktree matches the intended repository. Unset a stale `CLAUDE_PROJECT_DIR` first.

```bash
source "$HOME/.local/share/delivery-pipeline/env.sh"
command -v delivery scaffold conductor executor review-cli
delivery doctor
delivery tools
delivery schema scaffold_tasks
```

If skills are missing from the picker, read
`$HOME/.agents/skills/deliver/SKILL.md`,
`$HOME/.agents/skills/init-feature/SKILL.md`,
`$HOME/.agents/skills/feature-delivery/SKILL.md` or
`$HOME/.agents/skills/implement-task/SKILL.md` explicitly. For conflicting links use
`<delivery-pipeline checkout>/skills/<name>/SKILL.md` directly. Follow the same
approval and recovery rules as MCP. For any named delivery tool, inspect
`delivery schema NAME` and pass the same JSON argument object to
`delivery call NAME --stdin` or `delivery call NAME --input FILE`. Inspect the exit
status, `isError` and `details`, including the workflow stage. Stop on failure.
Never retry a mutation just because the shell was interrupted.

Before executing a task, run `delivery doctor --review` for the default task model
or `delivery doctor --review MODEL` for the explicit `reviewModel` being passed.
Repeat for any escalation models. With no model, the check covers the default
provider and configured size routes. An explicit model bypasses size routing and
checks only its provider. No requests are sent. It does not select
the model, validate the key or prove network access. A nonzero exit blocks the trial.
The default task and size routes require `OPENCODE_API_KEY` and agent access to
`opencode.ai` unless the provider root is overridden. For an OpenAI-only task,
supply `OPENAI_API_KEY`, allow `api.openai.com` and explicitly pass the OpenAI
model to both the check and the task. `REVIEW_MODEL` alone does not change task
review. Use an approved runtime credential mechanism. Setup-only secrets are
unavailable during execution. Never persist credentials in the checkout or env.sh.

## Reproduce the hosted trial

From the pipeline checkout after activation, use an isolated test repository.
The test supplies a synthetic direction approval only for the fixed sample task.
It creates a baseline and a feature branch, changes source.txt, checks its exact
contents, invokes review, verifies one commit and reads Scaffold in a new process.

```bash
DELIVERY_CLOUD_TEST=native node --test tests/cli/cloud.test.mjs
```

Native mode exercises installed Conductor, Executor and Scaffold with a deterministic
review fixture. It cannot establish independent model approval. For the live test,
enable the default task provider at runtime. This opt-in run can incur model charges.
It uses the installed reviewer and stops if credentials are missing. Do not use
fixture executables for this run. Choose a persistent directory for TMPDIR.

```bash
mkdir -p "$HOME/delivery-trials"
TMPDIR="$HOME/delivery-trials" DELIVERY_CLOUD_KEEP=1 DELIVERY_CLOUD_TEST=live \
  node --test tests/cli/cloud.test.mjs
```

Save the printed repository path, instance and commit. Resume the same environment
in another hosted session with the worktree, Git metadata and ignored Scaffold state
intact. Activate env.sh again, change to the printed repository and run:

```bash
git rev-parse HEAD
git status --porcelain
echo '{"operation":"list","feature_id":"F"}' | delivery call scaffold_tasks --stdin |
  node -e 'const {workflow,tasks}=JSON.parse(require("fs").readFileSync(0)).details.data.feature;
    console.log(workflow.instance_id, tasks.F.status, tasks.F.checkpoint.commit)'
```

Require a clean worktree, the same instance, status `completed`, and a checkpoint
matching both the printed commit and HEAD. Missing state on a new container is a
persistence blocker. Do not initialise a replacement feature to simulate resume.

## BOT-92 trial evidence

A fresh home and clean shells without Codex on PATH resolved all five commands,
22 delivery tools and 11 skill links. Native mode passed with real Scaffold,
Conductor and Executor. A separate clean shell read the same completed task,
instance and commit. The live preflight exited 1 for missing `OPENCODE_API_KEY`
before execution. Live independent approval, automatic skill discovery and
persistence across distinct hosted sessions remain unverified.

## Claude cloud Stop hook

The Claude cloud platform installs `~/.claude/stop-hook-git-check.sh`, which asks for uncommitted
changes to be committed and pushed. Delivery keeps unreviewed work uncommitted between attempts,
so Claude setup and resume add a guard that skips the hook while Scaffold reports an issue in
progress in the current repository. Nothing reminds you to save that work during the issue. The
platform owns the file: setup leaves it unchanged if it does not recognise it.
