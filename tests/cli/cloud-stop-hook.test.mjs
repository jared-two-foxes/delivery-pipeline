import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const patcher = fileURLToPath(new URL("../../scripts/cloud-stop-hook.mjs", import.meta.url));
const posix = { skip: process.platform === "win32" };
// Stands in for the platform's hook: read the input, honour the early exit, then complain.
const original = `#!/bin/bash
input=$(cat)
skip_check=false
if [[ "$skip_check" = "true" ]]; then
  exit 0
fi
echo "uncommitted changes" >&2
exit 2
`;

function fixture(t, source = original) {
  const home = mkdtempSync(join(tmpdir(), "delivery's hook "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = join(home, "config");
  const bin = join(home, ".local/share/delivery-pipeline/venv/bin");
  mkdirSync(config, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const hook = join(config, "stop-hook-git-check.sh");
  writeFileSync(hook, source, { mode: 0o755 });
  const repo = join(home, "repo"), cwd = join(repo, "sub");
  mkdirSync(cwd, { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: config };
  const patch = () => execFileSync(process.execPath, [patcher], { env, stdio: "pipe" });
  const scaffold = body => writeFileSync(join(bin, "scaffold"), "#!/bin/bash\n" + body, { mode: 0o755 });
  const issues = inProgress => scaffold(`
    [[ -d .git ]] || exit 1
    if [[ $2 == list ]]; then echo '{"features":[{"id":"A"}]}'
    else echo '{"summary":{"counts":{"in_progress":${inProgress}}}}'; fi`);
  const stop = () => spawnSync(hook, { cwd, env, input: "{}", encoding: "utf8" }).status;
  return { hook, patch, scaffold, issues, stop };
}

test("the Stop hook is quiet only while an issue is in progress", posix, t => {
  const { hook, patch, scaffold, issues, stop } = fixture(t);
  patch();
  const patched = readFileSync(hook, "utf8");
  patch();
  assert.equal(readFileSync(hook, "utf8"), patched);
  issues(1);
  assert.equal(stop(), 0);
  issues(0);
  assert.equal(stop(), 2);
  scaffold("exit 1");
  assert.equal(stop(), 2);
  scaffold("echo not-json");
  assert.equal(stop(), 2);
});

test("an unrecognised Stop hook is left unchanged", posix, t => {
  const other = "#!/bin/bash\nexit 2\n";
  const { hook, patch } = fixture(t, other);
  patch();
  assert.equal(readFileSync(hook, "utf8"), other);
});
