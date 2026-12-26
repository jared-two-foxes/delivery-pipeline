import { implementNext } from '../../src/lib/delivery/loop.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, parseArgs, sessionResult } from '../../pi/implement-next/loop.mjs';

const task = id => ({ featureId: 'f', taskId: id, designRef: 'sha256:' + 'a'.repeat(64) });

test('parseArgs defaults to one task and accepts a feature id, --max and --all', () => {
  assert.deepEqual(parseArgs(''), { featureId: undefined, max: 1 });
  assert.deepEqual(parseArgs('feat --max=3'), { featureId: 'feat', max: 3 });
  assert.equal(parseArgs('--all').max, Infinity);
  for (const bad of ['--max=0', '--max=x', 'a b', '--nope']) assert.throws(() => parseArgs(bad), /Usage/);
});

test('single issue dispatch passes the assigned prompt to the host', async () => {
  let p;
  await implementNext({ max: 1, inspect: sequence(['t1', []]),
    runTask: async (_, session) => { p = session.prompt; return { kind: 'interrupted' }; } });
  assert.match(p, /^\/skill:implement-task /);
  // Pi splits the skill name at the first literal space, not at a newline.
  assert.equal(p.slice('/skill:'.length).split(' ')[0], 'implement-task');
  const assignment = JSON.parse(p.split('\n').at(-1));
  assert.deepEqual(assignment, {
    featureId: 'f', action: { kind: 'implement-issue', taskId: 't1' }, task: task('t1'),
  });
});

function sequence(...states) {
  return async () => {
    const [next, issues, instanceId = 'one'] = states.shift();
    return {
      state: { featureId: 'f', designRef: task('a').designRef, instanceId, issues },
      action: next ? { kind: 'implement-issue', taskId: next } : { kind: 'validate-feature' },
    };
  };
}
const done = id => ({ id, status: 'completed', checkpoint: 'commit-' + id });

test('one session per issue, stop for final validation', async () => {
  const ran = [];
  const result = await implementNext({ max: Infinity, runTask: async t => { ran.push(t.taskId); },
    inspect: sequence(['a', []], ['b', [done('a')]], [null, [done('a'), done('b')]]) });
  assert.deepEqual(ran, ['a', 'b']);
  assert.deepEqual(result.completed, ran);
  assert.match(describe(result), /validate-feature/);
});

test('stops at max', async () => {
  const result = await implementNext({ max: 1, runTask: async () => {},
    inspect: sequence(['a', []], ['b', [done('a')]]) });
  assert.equal(result.kind, 'limit');
  assert.deepEqual(result.completed, ['a']);
});

test('no advancement without a persisted checkpoint or across a feature reset', async () => {
  const run = inspect => implementNext({ max: Infinity, runTask: async () => {}, inspect });
  for (const status of ['blocked', 'completed']) {
    const result = await run(sequence(['a', []], ['b', [{ id: 'a', status }]]));
    assert.equal(result.reason, 'incomplete');
    assert.equal(result.status, status === 'completed' ? 'awaiting checkpoint' : status);
  }
  const reset = await run(sequence(['a', []], [null, [done('a')], 'new']));
  assert.equal(reset.kind, 'failed');
  assert.equal(reset.stage, 'reconcile');
  assert.match(reset.message, /changed/);
});

test('failures identify the phase and preserve checkpointed work', async () => {
  const fail = async () => { throw new Error('boom'); };
  const initial = await implementNext({ max: 1, inspect: fail, runTask: fail });
  assert.equal(initial.stage, 'inspect');
  const result = await implementNext({ max: 2,
    inspect: sequence(['a', []], ['b', [done('a')]]),
    runTask: async t => { if (t.taskId === 'b') await fail(); } });
  assert.equal(result.kind, 'failed');
  assert.equal(result.stage, 'execute');
  assert.deepEqual(result.completed, ['a']);
  assert.deepEqual(result.task, task('b'));
  assert.match(describe(result), /boom/);
});

test('human input, approval and blocks stop before dispatch', async () => {
  for (const action of [{ kind: 'request-input', question: 'Which fixtures?' },
    { kind: 'await-approval' }, { kind: 'blocked', reason: 'invalid-graph' }]) {
    const result = await implementNext({ max: 1, inspect: async () => ({ action }), runTask: assert.fail });
    assert.equal(result.kind, action.kind === 'blocked' ? 'blocked' : 'interrupted');
    assert.deepEqual(result.action, action);
    if (action.question) assert.match(describe(result), /Which fixtures/);
  }
});

test('host cancellation and abort stop without starting another session', async () => {
  const cancelled = await implementNext({ max: Infinity, inspect: sequence(['a', []]),
    runTask: async () => ({ cancelled: true }) });
  assert.equal(cancelled.reason, 'cancelled');
  assert.deepEqual(cancelled.completed, []);
  const aborted = await implementNext({ max: 1, signal: AbortSignal.abort(),
    inspect: assert.fail, runTask: assert.fail });
  assert.equal(aborted.reason, 'cancelled');
});

test('a question raised during implementation survives reconciliation', async () => {
  const read = sequence(['a', []], [null, [{ id: 'a', status: 'in_progress' }]]);
  const result = await implementNext({ max: 1, runTask: async () => {}, inspect: async () => {
    const progress = await read();
    if (progress.state.issues.length) progress.action = { kind: 'request-input', question: 'Which tenant?' };
    return progress;
  } });
  assert.equal(result.reason, 'human');
  assert.match(describe(result), /Which tenant/);
});

test('full delivery requires a feature and scopes retries to a single explicit receipt', () => {
  const reference = 'sha256:' + 'a'.repeat(64);
  assert.deepEqual(parseArgs('F', 'deliver'), { featureId: 'F', max: 20 });
  assert.deepEqual(parseArgs('F --max=3 --retry-from=' + reference, 'deliver'),
    { featureId: 'F', max: 3, retryFrom: reference });
  assert.throws(() => parseArgs('--all', 'deliver'), /Usage/);
  assert.throws(() => parseArgs('F --retry-from=anything', 'deliver'), /Usage/);
  assert.throws(() => parseArgs('F --retry-from=' + reference), /Usage/);
});
