import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewSettings } from '../../src/lib/review/adapter.mjs';
import { failureEnvelope } from '../../src/lib/failure/report.mjs';

test('an over-limit review budget is reported as an argument error', () => {
  assert.throws(() => reviewSettings({ wallClockBudgetSecs: 601 }), { code: 'INVALID_ARGUMENTS', message: /between 1 and 600/ });
  const envelope = failureEnvelope('rewrite_feature_history',
    { status: 'BLOCKED', reason: 'INVALID_ARGUMENTS', message: 'wallClockBudgetSecs must be an integer between 1 and 600' });
  assert.equal(envelope.code, 'INVALID_ARGUMENTS');
});
