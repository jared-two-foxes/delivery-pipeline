import { trackProcesses } from '../commands/usage.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';

// Keep concurrent invocations isolated. No source, identifiers, commands or agent text.
const runs = new AsyncLocalStorage();
export async function measureRun(onMetrics, run) {
  if (!onMetrics) return run();
  const start = performance.now();
  const report = { schema: 'delivery.metrics/v1', sessions: 0, promptBytes: 0,
    processes: { git: 0, scaffold: 0, check: 0, runner: 0 }, stages: {}, actions: {}, outcomes: {} };
  const result = await runs.run(report, () => trackProcesses(report.processes, run));
  const summary = { ...report, durationMs: Math.round(performance.now() - start),
    result: result.kind, checkpoints: result.completed.length };
  // Observers cannot change a delivery result or hold up publication.
  try { Promise.resolve(onMetrics(structuredClone(summary))).catch(() => {}); } catch {}
  return result;
}

export async function timed(group, key, fn) {
  const metrics = runs.getStore();
  if (!metrics) return fn();
  const bucket = metrics[group][key] ??= { count: 0, ms: 0 };
  bucket.count++;
  const start = performance.now();
  try { return await fn(); }
  finally { bucket.ms = Math.round((bucket.ms + performance.now() - start) * 1000) / 1000; }
}

export function countSession(prompt) {
  const metrics = runs.getStore();
  if (metrics) {
    metrics.sessions++;
    metrics.promptBytes += Buffer.byteLength(prompt);
  }
}

export function countOutcome(kind) {
  const metrics = runs.getStore();
  if (metrics) metrics.outcomes[kind] = (metrics.outcomes[kind] ?? 0) + 1;
}
