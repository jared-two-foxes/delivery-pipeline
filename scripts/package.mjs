import { cpSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = file => JSON.parse(readFileSync(join(root, file), "utf8"));
const write = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
};

const { name, description, version, license } = read("package.json");
const claude = read(".claude-plugin/plugin.json");
const mcp = read("mcp/package.json");
const lock = read("package-lock.json");
const command = process.argv[2];
if (!["sync", "codex", "check"].includes(command)) throw new Error("Expected sync, codex or check");

for (const entry of [claude, mcp, lock, lock.packages[""], lock.packages.mcp]) {
  if (command === "sync") entry.version = version;
  if (entry.version !== version) throw new Error("Release version drift. Run npm run sync:version");
}
if (command === "sync") {
  write(join(root, ".claude-plugin/plugin.json"), claude);
  write(join(root, "mcp/package.json"), mcp);
  write(join(root, "package-lock.json"), lock);
}

if (command === "codex") {
  // Stage only skills and supporting documentation. Never import the Claude
  // manifest, server, credentials, or workspace-specific state into Codex.
  const output = join(root, "dist/codex");
  const plugin = join(output, "plugins", name);
  rmSync(output, { recursive: true, force: true });
  write(join(output, ".agents/plugins/marketplace.json"), {
    name: "delivery-tools",
    plugins: [{
      name, source: { source: "local", path: "./plugins/" + name },
      policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
      category: "Productivity",
    }],
  });
  write(join(plugin, "plugin.json"), {
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name, version, description, license,
  });
  for (const file of ["skills", "LICENSE", "docs/codex-cloud.md", "src/tools/review/README.md",
    "src/tools/execute-and-review/docs", "src/tools/execute-and-review/RECOVERY.md"]) {
    cpSync(join(root, file), join(plugin, file), {
      recursive: true,
      filter(source) {
        const stat = lstatSync(source);
        return stat.isDirectory() || (stat.isFile() && (source.endsWith(".md") || basename(source) === "LICENSE"));
      },
    });
  }
  console.log(output);
}
