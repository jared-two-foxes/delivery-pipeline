// Best-effort record of what each review cost, so the starting-model thresholds (routing.mjs) and the
// escalation chain can be tuned from real data. One JSON line per review run; never blocks or fails a
// review, and never records source, requirements text, findings or credentials.
//
// REVIEW_TELEMETRY=off disables it; REVIEW_TELEMETRY_PATH overrides the default
// ~/.delivery-pipeline/review-telemetry.jsonl. It is skipped under `node --test` unless the path is explicit.
import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export function telemetryPath(env = process.env) {
  if (/^(0|off|false|no)$/i.test(env.REVIEW_TELEMETRY ?? "")) return null;
  if (env.REVIEW_TELEMETRY_PATH) return env.REVIEW_TELEMETRY_PATH;
  if (env.NODE_TEST_CONTEXT) return null;
  return path.join(homedir(), ".delivery-pipeline", "review-telemetry.jsonl");
}

// Shallow numeric fields only (tokens, turns, cost); the review engine's usage shape is not fixed.
export function numericUsage(usage) {
  if (!usage || typeof usage !== "object") return undefined;
  const out = {};
  for (const [key, value] of Object.entries(usage).slice(0, 24))
    if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
  return Object.keys(out).length ? out : undefined;
}

export async function recordReview(entry, env = process.env) {
  const file = telemetryPath(env);
  if (!file) return;
  try {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await appendFile(file, JSON.stringify({ schema: "pi.review-telemetry/v1", ts: new Date().toISOString(), ...entry }) + "\n",
      { mode: 0o600 });
  } catch { /* Telemetry must never affect a review. */ }
}
