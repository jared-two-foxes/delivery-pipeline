import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const skill = await readFile(path.join(root, "skills/retro/SKILL.md"), "utf8");

test("retro skill has valid frontmatter", () => {
  const match = skill.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(match, "SKILL.md must start with a frontmatter block");
  const frontmatter = match[1];
  assert.match(frontmatter, /^name: retro$/m);
  assert.match(frontmatter, /^description: >/m);
  assert.match(frontmatter, /^disable-model-invocation: true$/m);
});

test("retro skill is read-only and proposes rather than edits", () => {
  assert.match(skill, /never edits, never reruns checks, and never calls a write operation/);
  assert.match(skill, /Stay within these reads/);
  assert.match(skill, /Propose changes to `AGENTS.md`, checks and source for the user to review/);
});

test("retro skill reads Scaffold state only through read-only tools, never the ledger files", () => {
  for (const op of ["`summary`", "`issue`", "`requirements`", "`list`"]) {
    assert.ok(skill.includes(op), "Missing read-only Scaffold operation: " + op);
  }
  for (const tool of ["inspect_issue_attempt", "inspect_feature_validation", "inspect_feature_drift"]) {
    assert.ok(skill.includes(tool), "Missing read-only inspect tool: " + tool);
  }
  assert.match(skill, /never by opening `\.scaffold\/` files/);
  assert.doesNotMatch(skill, /Read.*ledger\.jsonl/);
});

test("retro skill covers the review telemetry and its off switch", () => {
  assert.ok(skill.includes("review-telemetry.jsonl"));
  assert.ok(skill.includes("REVIEW_TELEMETRY=off"));
});

test("retro skill routes pipeline defects away from steering fixes and remedies stay with the failure table", () => {
  assert.match(skill, /\*\*Pipeline defect\*\*/);
  assert.match(skill, /Not a steering fix/);
  assert.match(skill, /the `next` text in each failure is the single source/);
});

test("retro skill ties steering fixes to the AGENTS.md cascade the reviewer reads", () => {
  assert.match(skill, /The reviewer reads the same files/);
});

test("retro skill credits the inspiration without copying text", () => {
  assert.match(skill, /Inspired by the `retro` skill in \[mattpocock\/skills\]/);
  assert.match(skill, /MIT License, Copyright \(c\) 2026 Matt Pocock/);
  assert.match(skill, /shares no text with the original/);
});
