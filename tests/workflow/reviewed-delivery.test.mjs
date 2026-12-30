import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewedLoop } from '../../src/reviewed-delivery.mjs';
import { parseArgs } from '../../pi/implement-next/loop.mjs';

test('implementation, review and delivery require a feature and review only takes a feature', () => {
  for (const command of ['implement', 'review', 'delivery', 'deliver']) {
    assert.throws(() => parseArgs('', command));
    assert.equal(parseArgs('F', command).featureId, 'F');
  }
  assert.throws(() => parseArgs('F --all', 'review'));
});

const done = head => ({ kind: 'complete', result: { head }, completed: [head] });
const findings = { head: 'a', status: 'changes requested', open: [{ id: '1' }, { id: '2' }] };

test('one correction batch for all findings precedes a second independent review', async () => {
  const steps = [];
  let head = 'a';
  const outcome = await reviewedLoop({ max: 5, retryFrom: 'original' }, {
    async implement({ max, onAction, retryFrom }) {
      steps.push([head, max, retryFrom]);
      onAction('implement-issue');
      return done(head);
    },
    async review() {
      steps.push('review ' + head);
      return head === 'a' ? findings : { head, status: 'approved' };
    },
    async plan(assessment) {
      steps.push(assessment.open);
      head = 'b';
      return { kind: 'returned' };
    },
  });
  assert.deepEqual(steps, [['a', 5, 'original'], 'review a', findings.open, ['b', 2, undefined], 'review b']);
  assert.equal(outcome.assessment.status, 'approved');
  assert.deepEqual(outcome.completed, ['a', 'b']);
});

test('delivery stops at a limit, inconclusive result or unchanged reviewed commit', async () => {
  let calls = 0;
  const handlers = {
    implement: async () => done('a'),
    review: async () => { calls++; return findings; },
    plan: async () => ({ kind: 'returned' }),
  };
  assert.equal((await reviewedLoop({}, handlers)).kind, 'blocked');
  assert.equal(calls, 1);
  assert.equal((await reviewedLoop({ max: 1 }, { ...handlers, plan: assert.fail })).kind, 'limit');
  assert.equal((await reviewedLoop({ policy: { maxRetries: 0 } }, { ...handlers, plan: assert.fail })).kind, 'blocked');
  assert.equal((await reviewedLoop({}, { ...handlers, plan: assert.fail,
    review: async () => ({ head: 'a', status: 'indeterminate' }) })).kind, 'blocked');
  assert.equal((await reviewedLoop({}, { implement: async () => ({ kind: 'limit', completed: [] }),
    review: assert.fail })).kind, 'limit');
});
