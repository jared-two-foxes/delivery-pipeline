import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = file => readFile(path.join(root, file), "utf8");

test("feature workflow documents one task graph and distinct Pi skill boundaries", async () => {
  const overview = await read("docs/workflow-overview.md");
  for (const fragment of [
    "/skill:init-feature",
    "/skill:design",
    "/skill:implement-task",
    "/skill:feature-delivery",
    "approve_feature_direction",
    "design-finish",
    "run_feature_checks",
    "/skill:feature-questions",
    "scaffold_tasks",
    ".scaffold/features/<feature>.<instance>/ledger.jsonl",
    "schema version 3",
    ".scaffold/.tasks.lock",
    "Conductor",
  ]) {
    assert.ok(overview.includes(fragment), "Missing workflow guidance: " + fragment);
  }
  assert.match(overview, /does not start tasks, alter application source/);
  assert.match(overview, /merges remain human-owned/);
  assert.match(overview, /retired.*not alternate work-tracking interfaces/);
});

test("Scaffold guidance provides only task-state CLI inspection and no stack commands", async () => {
  const documents = [
    await read("docs/workflow-overview.md"),
    await read("skills/scaffold/SKILL.md"),
    await read("src/tools/scaffold/README.md"),
  ];
  for (const body of documents) {
    assert.match(body, /scaffold feature summary\s+--feature/);
    assert.match(body, /scaffold issue show\s+--feature/);
    assert.match(body, /scaffold design\s+select/);
    assert.match(body, /scaffold issue select\s+--feature/);
    assert.match(body, /scaffold_tasks/);
    for (const [, commands] of body.matchAll(/```(?:sh|bash|shell)?\n([\s\S]*?)```/g)) {
      assert.doesNotMatch(commands, /\bscaffold\s+(?:stack|status)\b/);
    }
  }
});
