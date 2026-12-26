import { AsyncLocalStorage } from 'node:async_hooks';

// The caller owns the counters. Process adapters only report a category.
const counters = new AsyncLocalStorage();
export const trackProcesses = (counts, fn) => counters.run(counts, fn);

export function countProcess(kind) {
  const counts = counters.getStore();
  if (counts) counts[kind]++;
}
