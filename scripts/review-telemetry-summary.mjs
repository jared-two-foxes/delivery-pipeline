#!/usr/bin/env node
// Summarize review telemetry by model and change size, to tune REVIEW_MODEL_ROUTES and escalation chains:
//   node scripts/review-telemetry-summary.mjs [path-to-review-telemetry.jsonl]
// Read-only. Shows, per model and size bucket, how often reviews finished and what they cost on average.
import { readFile } from "node:fs/promises";
import { telemetryPath } from "../src/lib/review/telemetry.mjs";

const file = process.argv[2] ?? telemetryPath({ ...process.env, NODE_TEST_CONTEXT: "" });
if (!file) { console.error("Telemetry is disabled (REVIEW_TELEMETRY=off)."); process.exit(1); }
const rows = (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean).flatMap(line => {
  try { return [JSON.parse(line)]; } catch { return []; }
});
if (!rows.length) { console.log("No review telemetry in " + file); process.exit(0); }

const bucket = lines => lines === undefined ? "unknown" : lines < 100 ? "<100" : lines < 500 ? "100-499" : lines < 2000 ? "500-1999" : "2000+";
const groups = new Map();
for (const r of rows) {
  const key = [r.model ?? "?", bucket(r.lines)].join("\t");
  (groups.get(key) ?? groups.set(key, []).get(key)).push(r);
}
const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
const fmt = v => v === undefined ? "-" : Number.isInteger(v) ? String(v) : v.toFixed(2);
const usageKeys = [...new Set(rows.flatMap(r => Object.keys(r.usage ?? {})))].sort();
console.log(["model", "lines", "runs", "complete%", "avg_s", ...usageKeys.map(k => "avg_" + k)].join("\t"));
for (const [key, group] of [...groups].sort()) {
  const complete = group.filter(r => r.status === "APPROVED" || r.status === "CHANGES_REQUESTED").length;
  console.log([...key.split("\t"), group.length, fmt(100 * complete / group.length),
    fmt(mean(group.map(r => r.durationMs).filter(Number.isFinite))?.valueOf() / 1000),
    ...usageKeys.map(k => fmt(mean(group.map(r => r.usage?.[k]).filter(Number.isFinite))))].join("\t"));
}
