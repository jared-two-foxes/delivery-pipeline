import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executionContext } from '../../src/lib/delivery/context.mjs';
import { dispatchDelivery } from '../../src/lib/delivery/loop.mjs';
import { sessionOutcome } from '../../src/lib/delivery/outcome.mjs';
import { countProcess } from '../../src/lib/commands/usage.mjs';
import { parseArgs, sessionResult } from '../../pi/implement-next/loop.mjs';

const action = { kind: 'implement-issue', taskId: 'one' };
const state = { featureId: 'F', instanceId: 'i', revision: 2, designRef: 'd', branch: 'topic',
  issues: [{ id: 'one', status: 'pending' }] };
const capsule = { feature: { id: 'F', task_revision: 2, design_ref: 'd', branch: 'topic' },
  issue: { id: 'one', design: { verification: 'run focused tests' } }, requirements: [{ text: 'scope' }] };

test('only complete, bound issue context crosses the session boundary', () => {
  const previous = { latest_findings: [{ message: 'fix this' }] };
  const small = executionContext(state, action, { ...capsule, history: 'private' }, previous);
  assert.deepEqual(small.previous, previous);
  assert.equal(small.scope.issue.design.verification, 'run focused tests');
  assert.ok(!JSON.stringify(small).includes('private'));
  const large = executionContext(state, action, { ...capsule, requirements: ['雪'.repeat(10000)] });
  assert.equal(large.scope, undefined);
  assert.deepEqual(large.lookup, { tool: 'scaffold_tasks', operation: 'issue', feature_id: 'F', task_id: 'one' });
  for (const patch of [{ revision: 1 }, { featureId: 'other' }, { branch: 'main' }, { designRef: 'old' }])
    assert.throws(() => executionContext({ ...state, ...patch }, action, capsule), /changed/);
});

function run(outcome, after = state, onMetrics) {
  let reads = 0;
  return dispatchDelivery({
    max: 1, onMetrics,
    inspect: async () => {
      countProcess('scaffold');
      return reads++ ? { state: after, action: { kind: 'validate-feature' } } : { state, action };
    },
    handlers: { 'implement-issue': async () => outcome },
  });
}

test('session claims cannot advance without matching evidence and a checkpoint', async () => {
  const outcome = { kind: 'completed', evidenceRef: 'receipt' };
  const completed = { id: 'one', status: 'completed', receipt: 'receipt' };
  assert.equal((await run(outcome)).kind, 'failed');
  assert.equal((await run(outcome, { ...state, issues: [completed] })).reason, 'incomplete');
  const checkpoint = { ...state, issues: [{ ...completed, checkpoint: 'head' }] };
  assert.deepEqual((await run(outcome, checkpoint)).completed, ['one']);
  assert.equal((await run(outcome, { ...checkpoint, instanceId: 'new' })).kind, 'failed');
  assert.throws(() => sessionOutcome({ kind: 'unknown' }), /Invalid/);
  assert.throws(() => sessionOutcome({ kind: 'needs-input', question: ' ' }), /Invalid/);
});

test('typed stops retain their cause and cannot override a replaced feature', async () => {
  for (const kind of ['blocked', 'needs-design']) {
    const outcome = { kind, reason: 'missing dependency' };
    assert.equal((await run(outcome)).action.cause, kind);
    assert.equal((await run(outcome, { ...state, instanceId: 'new' })).kind, 'failed');
  }
  assert.equal((await run({ kind: 'needs-input', question: 'Which tenant?' })).action.question, 'Which tenant?');
  assert.equal((await run({ kind: 'interrupted' })).reason, 'cancelled');
});

test('concurrent metrics stay isolated, omit free text and tolerate a broken observer', async () => {
  let a, b;
  const result = await Promise.all([
    run({ kind: 'interrupted' }, state, m => { a = m; throw Error('ignore'); }),
    run({ kind: 'blocked', reason: 'secret' }, state, m => { b = m; }),
  ]);
  assert.equal(result[0].reason, 'cancelled');
  assert.equal(a.processes.scaffold, 1);
  assert.equal(b.processes.scaffold, 2);
  assert.equal(b.outcomes.blocked, 1);
  assert.ok(!JSON.stringify(b).includes('secret'));
});

test('Pi counts child usage and handles provider stops without interpreting assistant prose', () => {
  assert.equal(parseArgs('F --metrics', 'deliver').metrics, true);
  const usage = { calls: 0, input: 0, output: 0, messages: 0 };
  const branch = [{ type: 'message', message: { role: 'assistant', usage: { input: 10, output: 2 },
    content: [{ type: 'text', text: 'complete' }, { type: 'toolCall' }] } }];
  assert.equal(sessionResult(branch, usage).kind, 'returned');
  assert.deepEqual(usage, { calls: 1, input: 10, output: 2, messages: 1 });
  branch[0].message.stopReason = 'error';
  assert.equal(sessionResult(branch, usage).kind, 'blocked');
  branch[0].message.stopReason = 'aborted';
  assert.equal(sessionResult(branch, usage).kind, 'interrupted');
});
