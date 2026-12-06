import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const skill = await readFile(path.join(root, "skills/retro/SKILL.md"), "utf8");

test("retro skill has valid frontmatter named after its directory", () => {
  const match = skill.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(match, "SKILL.md must start with a frontmatter block");
  const frontmatter = match[1];
  assert.match(frontmatter, /^name: retro$/m);
  assert.match(frontmatter, /^description: >/m);
  assert.match(frontmatter, /^disable-model-invocation: true$/m);
});

test("retro skill is read-only: it reads with Read and Grep and never edits or runs delivery CLIs", () => {
  assert.match(skill, /You change nothing/);
  assert.match(skill, /\*\*Read\*\* and\s+\*\*Grep\*\* only/);
  assert.match(skill, /Do not run builds, tests or the delivery CLIs/);
  assert.match(skill, /Memory files cannot be written while a\s+guarded delivery is active/);
});

test("retro skill reads the delivery's ledger and telemetry with the record names the code emits", () => {
  for (const fragment of [
    "ledger.jsonl",
    "failure-record",
    "attempt-record",
    "checkpoint-record",
    "review-telemetry.jsonl",
    "REVIEW_TELEMETRY=off",
    "`owner`",
    "`agent`, `user` or `bug`",
  ]) {
    assert.ok(skill.includes(fragment), "Missing retro evidence source: " + fragment);
  }
});

test("retro skill routes pipeline defects away from steering fixes", () => {
  assert.match(skill, /Pipeline defect\*\* \(`owner: bug`/);
  assert.match(skill, /It is not a steering fix/);
});

test("retro skill keeps MIT attribution to the upstream skill", () => {
  assert.match(skill, /mattpocock\/skills/);
  assert.match(skill, /MIT License, Copyright \(c\) 2026 Matt Pocock/);
});
