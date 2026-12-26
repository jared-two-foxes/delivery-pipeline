import { withInflightAttempt, recoveryFor } from '../../src/lib/delivery/recovery.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchDelivery } from '../../src/lib/delivery/loop.mjs';

function inspectSequence(...steps) {
  return async () => {
    const [kind, checkpoint, overrides] = steps.shift();
    return {
      state: { featureId: 'f', instanceId: 'i', designRef: 'd', branch: 'b', baseline: 'base',
        issues: [{ id: 'a', status: 'completed', receipt: 'pass', checkpoint }], ...overrides },
      action: ['implement-issue', 'checkpoint', 'resume-issue', 'recover-attempt'].includes(kind) ? { kind, taskId: 'a' } : { kind },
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

test('a handler cannot claim success with an unsupported outcome', async () => {
  const result = await dispatchDelivery({
    inspect: inspectSequence(['validate-feature'], ['validate-feature']),
    max: Infinity, handlers: { 'validate-feature': async () => ({ kind: 'complete' }) },
  });
  assert.equal(result.kind, 'failed');
  assert.equal(result.stage, 'execute');
  assert.match(result.message, /Invalid delivery session outcome/);
});

test('a normal return without validation progress cannot trigger an automatic retry', async () => {
  let calls = 0;
  const result = await dispatchDelivery({
    inspect: inspectSequence(['validate-feature'], ['validate-feature']),
    max: Infinity, handlers: { 'validate-feature': async () => {
      calls++;
      return { kind: 'returned' };
    } },
  });
  assert.equal(calls, 1);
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

const active = patch => ({ issues: [{ id: 'a', status: 'in_progress', attempt: 3,
  attemptStatus: 'BLOCKED', receipt: 'latest', ...patch }] });

test('only an explicit current receipt permits a blocked attempt to continue', async () => {
  for (const retryFrom of [undefined, 'stale', 'latest']) {
    let calls = 0;
    const outcome = await dispatchDelivery({
      max: Infinity, retryFrom,
      inspect: inspectSequence(['resume-issue', null, active()], ['validate-feature', 'sha']),
      handlers: { 'resume-issue': async ({ recovery }) => {
        calls++;
        assert.deepEqual(recovery, { kind: 'retry', consumed: 3, reference: 'latest' });
      } },
    });
    if (retryFrom === 'latest') {
      assert.equal(calls, 1);
      assert.deepEqual(outcome.completed, ['a']);
    } else {
      assert.equal(calls, 0);
      assert.equal(outcome.reason, 'retry');
      assert.equal(outcome.recovery.reference, 'latest');
    }
  }
});

test('design changes cannot be bypassed by supplying a retry receipt', async () => {
  const outcome = await dispatchDelivery({
    max: 1, retryFrom: 'latest', handlers: { 'resume-issue': assert.fail },
    inspect: inspectSequence(['resume-issue', null, active({ attemptStatus: 'NEEDS_DESIGN' })]),
  });
  assert.equal(outcome.reason, 'design');
});

test('recovery hands off the retained invocation, suspension or validation identity', async () => {
  for (const [kind, state, expected] of [
    ['recover-attempt', active({ inflight: 'reservation', inflightAttempt: 4 }),
      { kind: 'inflight', reference: 'reservation', consumed: 4 }],
    ['resume-issue', active({ suspended: true, suspensionRef: 'parked' }),
      { kind: 'suspension', reference: 'parked', consumed: 3 }],
    ['resume-issue', active({ handoff: 'restored', head: 'restored' }),
      { kind: 'handoff', reference: 'restored', consumed: 3 }],
    ['recover-validation', { validationAttempt: 'v1' }, { kind: 'validation', attemptId: 'v1' }],
  ]) {
    const outcome = await dispatchDelivery({
      max: 2, inspect: inspectSequence([kind, null, state], ['validate-feature', 'sha']),
      handlers: { [kind]: async ({ recovery }) => {
        assert.deepEqual(recovery, expected);
        return { question: 'Continue?' };
      }, 'validate-feature': assert.fail },
    });
    assert.equal(outcome.reason, 'human');
    assert.equal(outcome.action.question, 'Continue?');
    assert.deepEqual(outcome.completed, kind === 'recover-validation' ? [] : ['a']);
  }
});

test('first and later reservations report the retained start attempt and reject mismatched evidence', async () => {
  for (const attempt of [1, 4]) {
    const { state, action } = await inspectSequence(['recover-attempt', null,
      active({ inflight: 'reservation', attempt: attempt === 1 ? undefined : 3 })])();
    const start = { featureInstanceId: 'i', task: { featureId: 'f', taskId: 'a', designRef: 'd' },
      result: { stage: 'STARTED' }, attempt };
    const projected = await withInflightAttempt(state, async ref => {
      assert.equal(ref, 'reservation');
      return start;
    });
    assert.equal(recoveryFor(projected, action).consumed, attempt);
    for (const patch of [{ featureInstanceId: 'old' }, { result: { stage: 'DONE' } }, { attempt: 0 }])
      await assert.rejects(withInflightAttempt(state, async () => ({ ...start, ...patch })), /Invalid in-flight/);
  }
});
