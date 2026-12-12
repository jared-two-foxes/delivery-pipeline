import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { deliveryMcpServerConfig } from "../../src/lib/host/pi.mjs";
import { deliveryTools } from "../../src/registry.mjs";
import { createTrial, runTrial } from "../helpers/host-trial.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const launcher = path.join(root, "mcp/start.mjs");
const config = JSON.parse(execFileSync(process.execPath, [path.join(root, "scripts/opencode.mjs")]));
const claude = JSON.parse(readFileSync(path.join(root, ".claude-plugin/plugin.json")));
const pi = deliveryMcpServerConfig(launcher);

test("OpenCode uses the shared skills and one local delivery server", () => {
  assert.deepEqual(config.skills.paths, [path.join(root, "skills")]);
  assert.deepEqual(Object.keys(config.mcp), ["delivery"]);
  assert.equal(config.mcp.delivery.type, "local");
  assert.equal(config.mcp.delivery.enabled, true);
  assert.deepEqual(config.mcp.delivery.command, [process.execPath, launcher]);
  assert.equal(config.mcp.delivery.timeout, pi.timeout * 1000);
});

// Exercise each host's actual launch declaration with the SDK, without requiring
// interactive clients or sending the fixture to a model in CI.
const hosts = {
  OpenCode: cwd => {
    const { command: [command, ...args], environment } = config.mcp.delivery;
    return { command, args, cwd, env: environment };
  },
  Pi: cwd => ({ command: pi.command, args: pi.args, cwd: path.resolve(cwd, pi.cwd), env: pi.env }),
  Claude: cwd => {
    const { command, args } = claude.mcpServers.delivery;
    return { command, args: args.map(arg => arg.replace("${CLAUDE_PLUGIN_ROOT}", root)),
      cwd: root, env: { CLAUDE_PROJECT_DIR: cwd } };
  },
};

for (const [host, launch] of Object.entries(hosts)) {
  test(host + " STDIO resumes approval and checkpoint in the target worktree",
    { skip: process.platform === "win32" }, async t => {
      const trial = createTrial(t);
      const entry = launch(trial.cwd);
      // An inherited Claude session must never redirect delivery into the checkout.
      const env = { ...trial.env, CLAUDE_PROJECT_DIR: path.join(trial.cwd, "wrong"), ...entry.env };
      let client;
      const connect = async () => {
        await client?.close();
        client = new Client({ name: host, version: "test" });
        await client.connect(new StdioClientTransport({ ...entry, env }));
        const { tools } = await client.listTools();
        assert.deepEqual(tools.map(tool => tool.name), deliveryTools().map(tool => tool.name));
      };
      t.after(async () => client?.close());
      await connect();
      await runTrial(trial, async (name, args) => {
        const result = await client.callTool({ name, arguments: args });
        assert.ok(!result.isError, result.content[0].text.slice(0, 1000));
        return JSON.parse(result.content[0].text);
      }, connect);
    });
}
