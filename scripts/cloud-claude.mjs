// Claude owns the plugin cache. Resolve the user installation by ID on every update.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const id = "delivery-pipeline@delivery-pipeline";
const name = "delivery-pipeline";
const doctor = process.argv[2] === "doctor";
const json = path => JSON.parse(readFileSync(path, "utf8"));
const expected = json(join(repo, "package.json")).version;
const plugin = (...args) => execFileSync("claude", ["plugin", ...args], { stdio: "inherit" });
const list = (...args) => JSON.parse(execFileSync("claude", ["plugin", ...args, "list", "--json"], { encoding: "utf8" }));
const installed = () => list().find(p => p.id === id && p.scope === "user");

if (!doctor) {
  const market = list("marketplace").find(m => m.name === name);
  if (!market) plugin("marketplace", "add", repo);
  else if (market.source !== "directory") plugin("marketplace", "update", name);
  const current = installed();
  if (!current) plugin("install", id, "--scope", "user");
  else if (current.version !== expected || process.argv[2] === "update")
    plugin("update", id, "--scope", "user");
}

const entry = installed();
if (!entry?.installPath || !entry.enabled || entry.version !== expected)
  throw new Error(`Expected enabled user plugin ${id} at ${expected}. Check claude plugin list --json`);
const path = entry.installPath;
const manifest = json(join(path, ".claude-plugin/plugin.json"));
if (manifest.name !== name || manifest.version !== expected || !manifest.mcpServers?.delivery ||
    !existsSync(join(path, "skills/deliver/SKILL.md")))
  throw new Error("Incomplete or stale delivery plugin");
if (!doctor) execFileSync("npm", ["ci", "--prefix", path], { stdio: "inherit" });
execFileSync(process.execPath, [join(path, "mcp/start.mjs"), "--check"], { stdio: "inherit" });

const settings = join(process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME, ".claude"), "settings.json");
const config = existsSync(settings) ? json(settings) : {};
const groups = (config.hooks ??= {}).SessionStart ??= [];
const script = join(repo, "scripts/cloud-env-setup.sh").replaceAll("'", "'\\''");
const command = `bash '${script}' resume --claude`;
const registered = groups.some(g => !g.matcher && g.hooks?.some(h => h.type === "command" && h.command === command));
if (!registered) {
  if (doctor) throw new Error("Missing delivery SessionStart hook");
  groups.push({ hooks: [{ type: "command", command }] });
  mkdirSync(dirname(settings), { recursive: true });
  const tmp = settings + ".delivery-" + process.pid;
  writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  renameSync(tmp, settings);
}
