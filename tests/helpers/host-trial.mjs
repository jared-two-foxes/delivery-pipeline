import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { designReference } from "../../src/lib/scaffold/contracts.mjs";
import { conductorFixture, executorFixture, reviewFixture } from "./conductor-executables.mjs";

const delivery = fileURLToPath(new URL("../../cli/delivery", import.meta.url));
// Only for disposable test repositories. Synthetic approval never targets the caller's checkout.
export function createTrial(t, mode = "fixture") {
  assert.ok(["fixture", "native", "live"].includes(mode));
  const cwd = mkdtempSync(path.join(tmpdir(), "delivery-cloud-"));
  const keep = mode !== "fixture" && process.env.DELIVERY_CLOUD_KEEP === "1";
  if (!keep) t.after(() => rmSync(cwd, { recursive: true, force: true }));
  else t.diagnostic("Isolated test repository: " + cwd);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(path.join(cwd, ".gitignore"), ".scaffold/\n");
  writeFileSync(path.join(cwd, "source.txt"), "before");
  git("add", ".");
  git("commit", "-qm", "baseline");
  const baseline = git("rev-parse", "HEAD");
  const branch = "feature/cloud";
  git("switch", "-qc", branch);
  const env = { ...process.env, CLAUDE_PROJECT_DIR: "" };
  const bin = mode === "fixture" ? delivery : "delivery";
  if (mode === "live") {
    const preflight = spawnSync(bin, ["doctor", "--review"], { cwd, env, encoding: "utf8" });
    assert.equal(preflight.status, 0, preflight.error?.message ?? preflight.stdout);
  } else {
    env.REVIEW_FIXTURE_STATUS = "APPROVED";
    env.EXPECTED_REVIEW_REQUIREMENTS = "Source says after";
    env.REVIEW_MODEL_ROUTES = "[]";
  }
  for (const [key, source] of Object.entries({
    CONDUCTOR_BIN: conductorFixture, EXECUTOR_BIN: executorFixture, REVIEW_CLI_BIN: reviewFixture,
  })) {
    if (mode === "live" || (mode === "native" && key !== "REVIEW_CLI_BIN")) continue;
    env[key] = path.join(cwd, ".git", key + ".mjs");
    writeFileSync(env[key], "#!/usr/bin/env node\n" + source, { mode: 0o755 });
  }
  const requests = [];
  const call = (name, args) => requests.push({ name, args });
  const scaffold = (operation, rest = {}) => call("scaffold_tasks", { operation, feature_id: "F", ...rest });
  const context = "Replace before with after in source.txt";
  const designRef = designReference(context);
  scaffold("init", { payload: { id: "F", title: "Cloud", objective: context, context,
    requirements: [{ id: "R1", text: "Source says after" }], design_ref: designRef, baseline, branch } });
  scaffold("design-record", { task_id: "F", payload: { summary: context, verification: "Check source.txt",
    disposition: "leaf", approval: "Synthetic fixture approval" } });
  scaffold("design-finish");
  call("approve_feature_direction", { featureId: "F", designRef });
  scaffold("start", { task_id: "F" });
  call("execute_and_review", {
    task: { featureId: "F", taskId: "F", designRef }, baseRef: baseline, requirements: "",
    checkpoint: { defaultBranch: "main", protectedBranches: [] },
    input: JSON.stringify({ operations: [{ type: "edit_file", path: "source.txt",
      edits: [{ oldText: "before", newText: "after" }] }] }),
    checks: [{ name: "check source", command: [process.execPath, "-e",
      'require("node:assert").equal(require("node:fs").readFileSync("source.txt","utf8"),"after")'] }],
  });
  return { cwd, env, git, baseline, requests, keep, bin, mode };
}

export async function runTrial(trial, call, reconnect = async () => {}) {
  const { requests, git, cwd, mode, keep, baseline } = trial;
  let result;
  let instance;
  for (const request of requests) {
    result = await call(request.name, request.args);
    if (request.name === "approve_feature_direction") {
      const state = await call("scaffold_tasks", { operation: "list", feature_id: "F" });
      instance = state.data.feature.workflow.instance_id;
      assert.ok(instance);
      await reconnect();
    }
  }
  await reconnect();
  assert.equal(result.stage, "COMMITTED", JSON.stringify(result).slice(0, 1000));
  if (mode === "fixture") assert.equal(readFileSync(path.join(cwd, ".git/trace"), "utf8"), "executor\n");
  const feature = (await call("scaffold_tasks", { operation: "list", feature_id: "F" })).data.feature;
  assert.equal(feature.workflow.instance_id, instance);
  const task = feature.tasks.F;
  if (keep) t.diagnostic(JSON.stringify({ mode, instance: feature.workflow.instance_id, commit: task.checkpoint.commit }));
  assert.equal(task.status, "completed");
  assert.ok(feature.direction.scope_digest);
  assert.equal(task.attempts.length, 1);
  const [attempt] = task.attempts;
  assert.equal(attempt.status, "PASSED");
  assert.equal(task.checkpoint.parent, baseline);
  assert.equal(task.checkpoint.reference, attempt.receipt);
  assert.equal(task.checkpoint.tree, attempt.tree);
  assert.equal(task.checkpoint.tree, git("rev-parse", "HEAD^{tree}"));
  const evidence = feature.evidence.filter(entry => entry.receipt === attempt.receipt);
  assert.ok(evidence.length > 0);
  assert.ok(evidence.every(entry => entry.basis === "checks" && entry.instance_id === instance));
  assert.equal(readFileSync(path.join(cwd, "source.txt"), "utf8"), "after");
  assert.equal(task.checkpoint.commit, git("rev-parse", "HEAD"));
  assert.equal(git("rev-list", "--count", baseline + "..HEAD"), "1");
  assert.equal(git("status", "--porcelain"), "");
}
