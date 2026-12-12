import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { run } from "../../cli/commands.mjs";
import { createMcpCaller, mcpToolList } from "../../src/lib/host/mcp.mjs";
import { toolResult } from "../../src/lib/host/tool.mjs";
import { createValidator, deliveryTools } from "../../src/registry.mjs";
import { ledgerFeature } from "../helpers/ledger-feature.mjs";

const bin = fileURLToPath(new URL("../../cli/delivery", import.meta.url));
function cli(args, { env = {}, input, cwd, code = 0 } = {}) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    input, cwd, encoding: "utf8", timeout: 30000,
    env: { ...process.env, CLAUDE_PROJECT_DIR: "", ...env },
  });
  assert.equal(result.status, code, result.error?.message ?? (result.stderr + result.stdout).slice(0, 500));
  return JSON.parse(result.stdout);
}

test("CLI discovery matches the MCP inventory and exposes the actual input schema", () => {
  const expected = JSON.parse(JSON.stringify(mcpToolList(deliveryTools())));
  assert.deepEqual(cli(["tools"]).tools, expected);
  assert.deepEqual(cli(["schema", expected[0].name]), expected[0].inputSchema);
});

test("usage and malformed JSON are distinct from failed tool requests", () => {
  assert.match(cli(["call", "x"], { code: 2 }).error, /--stdin/);
  assert.match(cli(["call", "x", "--stdin"], { code: 2, input: "{" }).error, /JSON/);
  assert.equal(cli(["call", "scaffold_tasks", "--stdin"], { code: 1, input: "null" }).isError, true);
});

test("CLI and MCP validate before execution, preserve failures and share cancellation", async () => {
  const cwd = process.cwd();
  const seen = [];
  const tools = [{
    name: "probe", description: "Probe",
    parameters: { type: "object", additionalProperties: false, required: ["n"], properties: { n: { type: "integer" } } },
    async execute({ n }, host) {
      seen.push(host);
      if (n === 2) throw new Error("failed");
      if (n === 3) await new Promise((_, reject) => host.signal.addEventListener("abort", () => reject(host.signal.reason)));
      return toolResult({ ok: n === 1, cwd: host.cwd });
    },
  }];
  const mcp = createMcpCaller(tools, { cwd, validate: createValidator() });
  const call = (name, args, signal) => run(["call", name, "--stdin"], {
    tools, cwd, stdin: Readable.from([JSON.stringify(args)]), signal,
  });
  for (const [name, args] of [["unknown", {}], ["probe", {}], ["probe", { n: 1, extra: true }],
    ["probe", { n: 0 }], ["probe", { n: 1 }], ["probe", { n: 2 }]]) {
    const { code, body } = await call(name, args);
    const wire = await mcp(name, args);
    assert.deepEqual(wire, { content: body.content, isError: body.isError });
    assert.equal(code, args.n === 1 && !args.extra ? 0 : 1);
    if (!code) assert.deepEqual(body.details, { ok: true, cwd });
  }
  assert.equal(seen.length, 6);
  const controller = new AbortController();
  const { signal } = controller;
  const pending = Promise.all([call("probe", { n: 3 }, signal), mcp("probe", { n: 3 }, { signal })]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(seen.length, 8);
  assert.ok(seen.slice(-2).every(host => host.signal === signal));
  controller.abort(new Error("cancelled"));
  const [result, wire] = await pending;
  assert.equal(result.code, 1);
  assert.deepEqual(result.body, wire);
  assert.match(wire.content[0].text, /cancelled/);
  await call("probe", { n: 1 }, signal);
  assert.equal(seen.length, 8);
});

test("CLI file and stdin calls read the selected Scaffold worktree, including Claude's project override", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "delivery-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir });
  git("init", "-q");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "base");
  await ledgerFeature(dir);
  const input = JSON.stringify({ operation: "list", feature_id: "F" });
  const file = path.join(dir, "input.json");
  writeFileSync(file, input);
  const env = { CLAUDE_PROJECT_DIR: dir };
  const args = ["call", "scaffold_tasks"];
  const a = cli([...args, "--stdin"], { cwd: dir, input });
  const b = cli([...args, "--input", file], { env });
  // Launch Claude's declared command outside the feature worktree, as the plugin host can.
  const root = path.dirname(path.dirname(bin));
  const manifest = JSON.parse(readFileSync(path.join(root, ".claude-plugin/plugin.json"), "utf8"));
  const { command, args: serverArgs } = manifest.mcpServers.delivery;
  const client = new Client({ name: "plugin-test", version: "1" });
  await client.connect(new StdioClientTransport({
    command, args: serverArgs.map(arg => arg.replace("${CLAUDE_PLUGIN_ROOT}", root)),
    cwd: root, env: { ...process.env, ...env },
  }));
  t.after(() => client.close());
  const wire = await client.callTool({ name: "scaffold_tasks", arguments: JSON.parse(input) });
  assert.equal(a.details.ok, true);
  assert.deepEqual(a, b);
  assert.deepEqual(wire, { content: a.content, isError: false });
  const report = cli(["doctor"], { env: { ...env, EXECUTOR_BIN: path.join(dir, "missing") }, code: 1 });
  assert.equal(report.binaries.executor, null);
  assert.equal(report.tools, deliveryTools().length);
});
