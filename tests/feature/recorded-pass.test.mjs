import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../../src/lib/evidence/store.mjs';
import { requireRecordedPass, requireFeaturePass, TASK_ISSUER } from '../../src/lib/verification/recorded-pass.mjs';

test('bind the authenticated receipt to the latest attempt, including pre-upgrade checkpoints', () => {
  const binding = { featureId: 'F', taskId: 'T', designRef: 'design' };
  const record = { task: binding, featureInstanceId: 'a'.repeat(32), attempt: 1,
    args: { baseRef: 'base' }, after: { tree: 'tree' } };
  const attempt = { base: 'base', tree: 'tree', receipt: 'ref', status: 'PASSED', attempt: 1 };
  const evidence = { feature_id: 'F', task_id: 'T', result: 'PASSED', reference: 'ref', source: 'conductor' };
  const task = { id: 'T', status: 'completed', attempts: [attempt], history: [{ evidence }] };
  const feature = { id: 'F', design_ref: 'design', workflow: { instance_id: record.featureInstanceId }, tasks: { T: task } };
  const check = () => requireRecordedPass(feature, binding, 'ref', record);
  check();
  attempt.issuer = TASK_ISSUER;
  assert.throws(check, /completion/);
  evidence.source = TASK_ISSUER;
  check();
  for (const patch of [{ issuer: 'forged' }, { attempt: 2 }, { receipt: 'other' }, { tree: 'other' }, { status: 'BLOCKED' }]) {
    task.attempts = [attempt, { ...attempt, ...patch }];
    assert.throws(check, /latest verified attempt/);
  }
  task.attempts = [attempt];
  feature.workflow.instance_id = 'b'.repeat(32);
  assert.throws(check, /different feature instance/);
});

test('a claimed pass cannot replace a meaningful retained feature result', () => {
  const plan = { review: null, checks: [{ name: 'build' }, { name: 'test', successPattern: 'success' }] };
  const checks = plan.checks.map(definition => ({ name: definition.name, definition, meaningful: true,
    exit_code: 0, stdout: 'success', stderr: '' }));
  const feature = { id: 'F', design_ref: 'D', branch: 'dev', base: 'b', head: 'h', task_revision: 1, tasks: {} };
  const binding = { feature_id: 'F', design_ref: 'D', branch: 'dev', baseline: 'b', head: 'h',
    task_revision: 1, tree: 't', plan_digest: digest(JSON.stringify(plan)) };
  const snapshot = { head: 'h', tree: 't', digest: 'd', clean: true, bookkeepingVisible: false };
  const result = { schema: 'pi.feature-checks/v1', status: 'PASSED' };
  const record = { plan, checks, result, binding, before: snapshot, after: snapshot, attemptId: 'one', tasks: {}, review: null };
  const finished = { attempt_id: 'one', result: { ...result, binding, checks, review: null } };
  const check = () => requireFeaturePass(feature, finished, record);
  check();
  record.attemptId = 'two';
  assert.throws(check, /retained/);
  record.attemptId = 'one';
  checks[1].stdout = 'no exercises';
  assert.throws(check, /retained/);
});
