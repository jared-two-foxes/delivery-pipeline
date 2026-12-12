import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { pluginVersion } from "../../mcp/server.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = file => readFileSync(file, "utf8");
const json = file => JSON.parse(read(file));
const pkg = json(join(root, "package.json"));
const names = dir => readdirSync(dir).filter(name => existsSync(join(dir, name, "SKILL.md"))).sort();
const skills = names(join(root, "skills"));

function stage(t) {
  const dir = mkdtempSync(join(tmpdir(), "delivery package "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ["package.json", "package-lock.json", ".claude-plugin", "mcp/package.json",
    "scripts/package.mjs", "skills", "docs", "src/tools", "LICENSE"]) {
    cpSync(join(root, file), join(dir, file), { recursive: true });
  }
  return dir;
}

function run(cwd, command) {
  execFileSync(process.execPath, ["scripts/package.mjs", command], { cwd, stdio: "pipe" });
}

test("release metadata agrees and a version bump requires synchronisation", t => {
  run(root, "check");
  assert.equal(pluginVersion(), pkg.version);
  const dir = stage(t);
  const version = "99.0.0-test.1";
  writeFileSync(join(dir, "package.json"), JSON.stringify({ ...pkg, version }));
  assert.throws(() => run(dir, "codex"), /version drift/);
  run(dir, "sync");
  run(dir, "codex");
  for (const file of [".claude-plugin/plugin.json", "mcp/package.json", "package-lock.json",
    "dist/codex/plugins/delivery-pipeline/plugin.json"]) {
    assert.equal(json(join(dir, file)).version, version, file);
  }
});

test("Codex ships the shared skill sources and references without loading another host", t => {
  const dir = stage(t);
  writeFileSync(join(dir, "skills/retro/.env"), "local configuration");
  run(dir, "codex");
  const base = join(dir, "dist/codex");
  const { plugins } = json(join(base, ".agents/plugins/marketplace.json"));
  assert.equal(plugins.length, 1);
  assert.equal(plugins[0].name, pkg.name);
  const plugin = resolve(base, plugins[0].source.path);
  const manifest = json(join(plugin, "plugin.json"));
  assert.equal(manifest.name, pkg.name);
  assert.equal(manifest.version, pkg.version);
  assert.deepEqual(Object.keys(manifest).sort(), ["$schema", "description", "license", "name", "version"]);
  assert.deepEqual(readdirSync(plugin).sort(), ["LICENSE", "docs", "plugin.json", "skills", "src"]);
  assert.equal(existsSync(join(plugin, "skills/retro/.env")), false);
  assert.ok(skills.length > 0);
  assert.deepEqual(names(join(plugin, "skills")), skills);
  for (const name of skills) {
    const file = join(plugin, "skills", name, "SKILL.md");
    const skill = read(file);
    assert.equal(skill, read(join(root, "skills", name, "SKILL.md")));
    assert.equal(skill.match(/^name: (.+)$/m)?.[1], name);
    assert.match(skill, /^description: .+/m);
  }
  // Follow links in supporting documents as well as the skill entry points.
  for (const name of readdirSync(plugin, { recursive: true })) {
    if (!name.endsWith(".md")) continue;
    const file = join(plugin, name);
    for (const [, link] of read(file).matchAll(/\]\(([^):]+\.md)\)/g)) {
      assert.ok(existsSync(resolve(dirname(file), link)), name + ": " + link);
    }
  }
});

test("Claude and Pi each register one delivery server with no edit hooks", () => {
  const claude = json(join(root, ".claude-plugin/plugin.json"));
  assert.equal(claude.name, pkg.name);
  assert.deepEqual(Object.keys(claude.mcpServers), ["delivery"]);
  assert.equal(claude.hooks, undefined);
  assert.deepEqual(pkg.pi.skills, ["./skills"]);
  assert.equal(pkg.dependencies.typebox, undefined);
  for (const file of ["hooks/hooks.json", ".mcp.json", "mcp.json", "pi/delivery-guard"]) {
    assert.equal(existsSync(join(root, file)), false, file);
  }
  const extensions = readdirSync(join(root, "pi")).map(dir => join(root, "pi", dir, "index.ts"))
    .filter(existsSync).map(read).join("\n");
  assert.equal(extensions.match(/\.registerMcpServer\(/g)?.length, 1);
});
