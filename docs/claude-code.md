# Delivery pipeline for Claude Code

The Claude Code plugin (`.claude-plugin/plugin.json`) provides shared skills and delivery tools.

The plugin **serves the delivery tools** (`scaffold_tasks`, `execute_and_review`, checkpoints, validation, recovery,
review) through the MCP server in `../mcp`, declared in `plugin.json`. There is deliberately no root `.mcp.json`: Claude Code would also load it as a project server in this repository, where `${CLAUDE_PLUGIN_ROOT}` is unset, and that duplicate fails to start.

For Claude Code on the web, use [Cloud installation](cloud-install.md)
and start with `/delivery-pipeline:deliver SA-733`.

## Use it

```sh
npm ci                                   # once, at the repository root; the plugin must contain its own dependencies
claude --plugin-dir /absolute/path/to/delivery-pipeline
```

Validate the local plugin with `claude plugin validate .`.

Tool names come from Claude Code's plugin naming rule, `mcp__plugin_<plugin>_<server>__<tool>`, so
`execute_and_review` is `mcp__plugin_delivery-pipeline_delivery__execute_and_review`. Pi's names differ
(`mcp__delivery__...`). The shared skills refer to tools by their bare names and rely on the model matching them against the tool list; see "Skills" below.

Approvals (`approve_delivery_amendment`, `adopt_foreign_commits`, `accept_feature`, and the recovery confirmations of
`abandon_inflight_attempt` and `reconcile_external_changes`) show no dialog. The agent states the concrete change in chat
and calls the tool only after the user says yes. A dialog that never appears (mobile, remote or headless clients) would
stall the pipeline, so none is used.

## Skills

The skills in `../skills/` are shared with Pi and Codex and written host-neutrally: other skills are referred to by name and
tools by bare name, so Claude Code loads them from the plugin root unchanged. Claude resolves a bare tool name such as
`execute_and_review` to `mcp__plugin_delivery-pipeline_delivery__execute_and_review`, and a skill name such as
`implement-task` to `delivery-pipeline:implement-task`. Users invoke them as `/delivery-pipeline:<skill>`.

Not ported: `delivery-rules.md`. Pi injects it into the system prompt through the `delivery-prompt` extension and
this plugin has no equivalent yet. See [host verification](packaging.md) for the checks performed.

## Direct edits

The plugin leaves editing and shell permissions to Claude Code. Delivery still checks
checkpoint history and reports commits outside the verified workflow.
