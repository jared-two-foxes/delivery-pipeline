import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createTrial, runTrial } from "../helpers/host-trial.mjs";

const delivery = fileURLToPath(new URL("../../cli/delivery", import.meta.url));
const posix = { skip: process.platform === "win32" };

test("cloud setup installs without registering MCP and preserves legacy registration", posix, t => {
  const home = mkdtempSync(path.join(tmpdir(), "cloud home "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // Stub network installers only. Use the checked-in CLI, actual skill links and MCP launcher.
  const stub = (name, body) => writeFileSync(path.join(home, name), "#!/bin/bash\nset -e\n" + body, { mode: 0o755 });
  stub("npm", "exit 0");
  stub("cargo", 'mkdir -p "$3/bin"; for tool in conductor executor review-cli; do cp /bin/true "$3/bin/$tool"; done');
  stub("python3", 'mkdir -p "$3/bin"; cp /bin/true "$3/bin/python"; cp /bin/true "$3/bin/scaffold"');
  stub("codex", 'echo "$*" >> "$HOME/registrations"');
  const env = { ...process.env, PATH: home + ":" + process.env.PATH, HOME: home, DELIVERY_SKIP_POSTGRES: "1" };
  const setup = (...args) => execFileSync("bash", [fileURLToPath(new URL("../../scripts/cloud-env-setup.sh", import.meta.url)),
    "--codex", ...args], { env, stdio: "pipe" });
  const registrations = path.join(home, "registrations");
  setup("--cli");
  setup("--cli");
  assert.equal(existsSync(registrations), false);
  const resolved = execFileSync("bash", ["-c",
    'source "$HOME/.local/share/delivery-pipeline/env.sh"; command -v delivery'], { env, encoding: "utf8" });
  assert.equal(realpathSync(resolved.trim()), realpathSync(delivery));
  assert.match(readFileSync(path.join(home, ".agents/skills/implement-task/SKILL.md"), "utf8"), /name: implement-task/);
  setup();
  assert.match(readFileSync(registrations, "utf8"), /^mcp add delivery /);
});

test("review preflight checks active routes without printing credentials", t => {
  const home = mkdtempSync(path.join(tmpdir(), "delivery-credentials-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const check = (vars, ...models) => {
    const result = spawnSync(process.execPath, [delivery, "doctor", "--review", ...models], {
      encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: "", OPENCODE_API_KEY: "",
        COPILOT_API_TOKEN: undefined, GITHUB_TOKEN: undefined, GITHUB_COPILOT_API_KEY: undefined,
        REVIEW_MODEL_ROUTES: "", OPENAI_API_KEY: "sensitive-example", ...vars },
    });
    assert.doesNotMatch(result.stdout + result.stderr, /sensitive-example/);
    return JSON.parse(result.stdout);
  };
  const missing = check({});
  assert.equal(missing.ok, false);
  assert.match(missing.review[0].error, /OPENCODE_API_KEY/);
  const routes = { REVIEW_MODEL_ROUTES: '[{"model":"anthropic/example","minFiles":2}]', ANTHROPIC_API_KEY: "" };
  assert.equal(check(routes).review[1].ok, false);
  for (const vars of [routes, { REVIEW_MODEL_ROUTES: undefined }, { REVIEW_MODEL_ROUTES: "invalid" }]) {
    assert.deepEqual(check(vars, "openai/example").review, [{ provider: "openai", ok: true }]);
  }
  const fallback = { GITHUB_COPILOT_API_KEY: "sensitive-example" };
  assert.equal(check(fallback, "copilot/example").review[0].ok, true);
  const shadowed = { ...fallback, GITHUB_TOKEN: "" };
  assert.equal(check(shadowed, "copilot/example").review[0].ok, false);
  assert.equal(check({ ...shadowed, COPILOT_API_TOKEN: "sensitive-example" }, "github-copilot/example").review[0].ok, true);
  assert.equal(check({ COPILOT_API_TOKEN: "", GITHUB_TOKEN: "sensitive-example" }, "copilot/example").review[0].ok, true);
});

// The synthetic approval applies only to this temporary repository. A live request
// requires explicit opt-in and successful credential preflight.
const mode = process.env.DELIVERY_CLOUD_TEST ?? "fixture";
test(`CLI-only delivery resumes a verified Scaffold checkpoint (${mode})`, posix, t => {
  const trial = createTrial(t, mode);
  const { bin, cwd, env } = trial;
  const call = (name, args) => {
    const result = spawnSync(bin, ["call", name, "--stdin"], {
      cwd, env, input: JSON.stringify(args), encoding: "utf8", timeout: mode === "live" ? 3600000 : 60000, maxBuffer: 8 * 1024 * 1024,
    });
    assert.equal(result.status, 0, result.error?.message ?? (result.stderr + result.stdout).slice(0, 1600));
    return JSON.parse(result.stdout).details;
  };
  return runTrial(trial, call);
});
