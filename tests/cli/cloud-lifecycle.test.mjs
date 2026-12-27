import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const script = join(repo, "scripts/cloud-env-setup.sh");
const posix = { skip: process.platform === "win32" };
const read = file => readFileSync(file, "utf8");

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "delivery's cloud "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, PATH: home + ":" + process.env.PATH, HOME: home,
    DELIVERY_SKIP_POSTGRES: "1", CLAUDE_CONFIG_DIR: join(home, "config"), CHECKOUT: repo,
    CLAUDE_PROJECT_DIR: "", OPENCODE_API_KEY: "fixture", OPENAI_API_KEY: "fixture",
    GITHUB_TOKEN: "fixture", ANTHROPIC_API_KEY: "fixture", REVIEW_MODEL_ROUTES: "[]" };
  const stub = (file, body) => writeFileSync(join(home, file), "#!/bin/bash\nset -eu\n" + body, { mode: 0o755 });
  stub("npm", 'echo "$*" >> "$HOME/npm-log"');
  stub("cargo", `echo "$*" >> "$HOME/rust-log"
    for name in conductor executor review-cli; do cp /bin/true "$3/bin/$name"; done`);
  stub("python3", 'mkdir -p "$3/bin"; cp /bin/true "$3/bin/python"; cp /bin/true "$3/bin/scaffold"');
  const run = (...args) => execFileSync("bash", args, { env, cwd: repo,
    input: args[0] === "-s" ? read(script) : "", encoding: "utf8", stdio: "pipe" });
  return { home, env, stub, run };
}

test("standalone Codex install, cached update, revision override and diagnostics", posix, t => {
  const { home, env, stub, run } = fixture(t);
  stub("git", `
    if [[ $1 == clone ]]; then
      dest="$7"
      mkdir -p "$dest/.git"
      for name in scripts cli skills; do ln -s "$CHECKOUT/$name" "$dest/$name"; done
    elif [[ $1 == -C ]]; then
      case "$3" in
        branch) echo main ;;
        config) echo https://github.com/jared-two-foxes/delivery-pipeline.git ;;
        status) if [[ -f "$HOME/dirty" ]]; then echo modified; fi ;;
        pull) touch "$HOME/pull" ;;
        *) exit 3 ;;
      esac
    else exec /usr/bin/git "$@"; fi`);
  const pipe = action => run("-s", "--", action, "--codex");
  pipe("install");
  assert.ok(existsSync(join(home, ".agents/skills/deliver/SKILL.md")));
  const log = join(home, "rust-log");
  const initial = read(log);
  assert.equal(initial.match(/--rev [0-9a-f]{40}/g).length, 3);
  writeFileSync(join(home, "dirty"), "");
  assert.throws(() => pipe("update"), /local changes/);
  rmSync(join(home, "dirty"));
  pipe("update");
  assert.ok(existsSync(join(home, "pull")));
  assert.equal(read(log), initial);
  pipe("doctor");
  env.DELIVERY_EXECUTOR_REV = "a".repeat(40);
  assert.throws(() => pipe("doctor"), /stale executor/);
  pipe("update");
  assert.equal(read(log).trim().split("\n").length, 4);
  pipe("resume");
});

test("Claude targets the user plugin, preserves hooks and rejects version drift", posix, t => {
  const { home, env, stub, run } = fixture(t);
  mkdirSync(env.CLAUDE_CONFIG_DIR);
  const file = join(env.CLAUDE_CONFIG_DIR, "settings.json");
  const other = { hooks: [{ type: "command", command: "keep" }] };
  writeFileSync(file, JSON.stringify({ hooks: { SessionStart: [other] }, unrelated: true }));
  const version = JSON.parse(read(join(repo, "package.json"))).version;
  stub("claude", `echo "$*" >> "$HOME/claude-log"
    case "$*" in
      'plugin marketplace list --json') if [[ -f "$HOME/installed" ]]; then echo '[{"name":"delivery-pipeline","source":"directory"}]'; else echo '[]'; fi ;;
      'plugin list --json') if [[ -f "$HOME/installed" ]]; then cat "$HOME/list"; else echo '[]'; fi ;;
      'plugin install delivery-pipeline@delivery-pipeline --scope user') touch "$HOME/installed" ;;
      'plugin marketplace add '*|'plugin update delivery-pipeline@delivery-pipeline --scope user') ;;
      *) exit 2 ;;
    esac`);
  const inventory = v => writeFileSync(join(home, "list"), JSON.stringify([
    { id: "other", installPath: "/wrong" },
    { id: "delivery-pipeline@delivery-pipeline", scope: "user", version: v, enabled: true, installPath: repo },
  ]));
  inventory(version);
  run(script);
  run(script, "update", "--claude");
  const settings = JSON.parse(read(file));
  assert.equal(settings.unrelated, true);
  assert.deepEqual(settings.hooks.SessionStart[0], other);
  assert.equal(settings.hooks.SessionStart.length, 2);
  assert.doesNotMatch(read(join(home, "npm-log")), /wrong/);
  assert.match(read(join(home, "claude-log")), /plugin update delivery-pipeline@delivery-pipeline/);
  env.CLAUDE_ENV_FILE = join(home, "session");
  run("-c", settings.hooks.SessionStart[1].hooks[0].command);
  assert.match(read(env.CLAUDE_ENV_FILE), /env.sh/);
  run(script, "doctor", "--claude");
  inventory("0.0.1");
  assert.throws(() => run(script, "doctor", "--claude"), /Expected enabled/);
});
