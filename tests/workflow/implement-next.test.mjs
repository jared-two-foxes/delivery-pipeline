import { implementNext } from '../../src/lib/delivery/loop.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, parseArgs, taskPrompt } from '../../pi/implement-next/loop.mjs';

const task = id => ({ featureId: 'f', taskId: id, designRef: 'sha256:' + 'a'.repeat(64) });

test('parseArgs defaults to one task and accepts a feature id, --max and --all', () => {
  assert.deepEqual(parseArgs(''), { featureId: undefined, max: 1 });
  assert.deepEqual(parseArgs('feat --max=3'), { featureId: 'feat', max: 3 });
  assert.equal(parseArgs('--all').max, Infinity);
  for (const bad of ['--max=0', '--max=x', 'a b', '--nope']) assert.throws(() => parseArgs(bad), /Usage/);
});

test('prompt carries identity only and invokes implement-task', () => {
  const p = taskPrompt(task('t1'));
  assert.match(p, /^\/skill:implement-task /);
  // Pi splits the skill name at the first literal space, not at a newline.
  assert.equal(p.slice('/skill:'.length).split(' ')[0], 'implement-task');
  assert.match(p, /taskId: t1/);
  assert.match(p, /task\.designRef: sha256:/);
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
  const result = await implementNext({ max: Infinity, runTask: async t => ran.push(t.taskId),
    inspect: sequence(['a', []], ['b', [done('a')]], [null, [done('a'), done('b')]]) });
  assert.deepEqual(ran, ['a', 'b']);
  assert.deepEqual(result.completed, ran);
  assert.match(describe(result), /validate-feature/);
});

test('stops at max', async () => {
  const result = await implementNext({ max: 1, runTask: async () => {},
    inspect: sequence(['a', []], ['b', [done('a')]]) });
  assert.equal(result.stopped, 'max-reached');
  assert.deepEqual(result.completed, ['a']);
});

test('no advancement without a persisted checkpoint or across a feature reset', async () => {
  const run = inspect => implementNext({ max: Infinity, runTask: async () => {}, inspect });
  for (const status of ['blocked', 'completed']) {
    const result = await run(sequence(['a', []], ['b', [{ id: 'a', status }]]));
    assert.equal(result.stopped, 'not-completed');
    assert.equal(result.status, status === 'completed' ? 'awaiting checkpoint' : status);
  }
  await assert.rejects(run(sequence(['a', []], [null, [done('a')], 'new'])), /changed/);
});

test('a failing child session propagates', async () => {
  await assert.rejects(implementNext({ max: 1, inspect: sequence(['a', []]),
    runTask: async () => { throw new Error('boom'); } }), /boom/);
});
