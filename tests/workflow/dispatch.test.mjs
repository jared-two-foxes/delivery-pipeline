import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchDelivery } from '../../src/lib/delivery/loop.mjs';

function inspectSequence(...steps) {
  return async () => {
    const [kind, checkpoint, overrides] = steps.shift();
    return {
      state: { featureId: 'f', instanceId: 'i', designRef: 'd', branch: 'b', baseline: 'base',
        issues: [{ id: 'a', status: 'completed', checkpoint }], ...overrides },
      action: ['implement-issue', 'checkpoint'].includes(kind) ? { kind, taskId: 'a' } : { kind },
    };
  };
}

test('a pending checkpoint can only continue through a registered handler', async () => {
  const calls = [];
  const result = await dispatchDelivery({
    inspect: inspectSequence(['implement-issue'], ['checkpoint'], ['validate-feature', 'sha']),
    max: Infinity, handlers: {
      'implement-issue': async () => { calls.push('start'); },
      checkpoint: async ({ task }) => { calls.push(task.taskId); },
    },
  });
  assert.deepEqual(calls, ['start', 'a']);
  assert.deepEqual(result, { kind: 'handoff', action: { kind: 'validate-feature' }, completed: ['a'] });
});

test('a handler cannot claim success or trigger an automatic retry', async () => {
  const result = await dispatchDelivery({
    inspect: inspectSequence(['validate-feature'], ['validate-feature']),
    max: Infinity, handlers: { 'validate-feature': async () => ({ kind: 'complete' }) },
  });
  assert.equal(result.reason, 'stalled');
});

test('branch drift prevents dispatch of the next action', async () => {
  const result = await dispatchDelivery({
    inspect: inspectSequence(['implement-issue'], ['validate-feature', 'sha', { branch: 'other' }]),
    max: 2, handlers: { 'implement-issue': async () => {}, 'validate-feature': assert.fail },
  });
  assert.equal(result.stage, 'reconcile');
  assert.match(result.message, /changed/);
});

test('approval cannot be automated by registering a handler', async () => {
  const result = await dispatchDelivery({ max: 1, inspect: inspectSequence(['await-approval']),
    handlers: { 'await-approval': assert.fail } });
  assert.equal(result.reason, 'human');
});
