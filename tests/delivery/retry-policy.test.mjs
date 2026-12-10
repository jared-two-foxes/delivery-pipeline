import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  diagnosticSignature,
  stallDecision,
  infrastructureDecision,
  failureObservation,
} from '../../src/tools/execute-and-review/retry-policy.mjs';
import {
  updateContext,
  renderContext,
  validContextContinuation,
} from '../../src/lib/delivery-state/delivery-context.mjs';
import { obligationsVerified } from '../../src/lib/verification/obligations.mjs';
const checks = [{ name: 'regression', command: ['cargo', 'test', 'status'], successCondition: ['validate-results'] }];
const context = () => ({ schema: 'pi.delivery-context/v1', original: 'Reject invalid statuses', design: { reference: 'design', summary: 'Validate imports', verification: 'Regression', approval: 'direction' }, updates: [], obligations: [] });
const record = (category, n, diagnostic = 'same error', tree = 'a') => ({ startedReference: 'intent-' + n,
  recordedAt: new Date(1000 * n).toISOString(), after: { tree }, args: { reviewEnvironment: 'env', checks },
  result: { status: 'NEEDS_DESIGN', conductor: category === 'review' ? { phase: 'review', checks: [],
    review: { status: 'CHANGES_REQUESTED', reason: 'REVIEW_COMPLETED', findings: [{ blocking: true, path: 'status.rs', message: diagnostic }] } } :
    { phase: 'verification', checks: [{ name: 'regression', status: 'FAILED', exit_code: 1, stderr: diagnostic }] } } });

test('stall signatures remove timing noise, preserve substantive diagnostics and detect recurring trees', () => {
  assert.equal(diagnosticSignature('E0308 mismatch 10ms'), diagnosticSignature('E0308 mismatch 90ms'));
  assert.notEqual(diagnosticSignature('E0308 mismatch'), diagnosticSignature('E0412 missing type'));
  assert.equal(stallDecision([record('test', 1), record('test', 2)], { input: '{"operations":[]}' }), null);
  assert.equal(stallDecision([1, 2, 3].map(n => record('test', n)), {}).reason, 'DIAGNOSIS_REQUIRED');
  assert.equal(stallDecision([record('test', 1, 'a', 'A'), record('test', 2, 'b', 'B'),
    record('test', 3, 'a', 'A'), record('test', 4, 'b', 'B')], {}).reason, 'DIAGNOSIS_REQUIRED');
  assert.equal(stallDecision([record('test', 1, 'compile'), record('test', 2, 'test'), record('review', 3, 'status finding')], {}), null);
});

test('a failure after an APPROVED review is not a recurring review finding', () => {
  const approved = n => ({ ...record('review', n), result: { status: 'BLOCKED', reason: 'COMMIT_GATE_FAILED',
    conductor: { phase: 'review', checks: [], review: { status: 'APPROVED', reason: 'REVIEW_COMPLETED', findings: [] } } } });
  assert.equal(failureObservation(approved(1)).category, 'finalization');
  assert.equal(stallDecision([1, 2, 3, 4].map(approved), { input: '{"operations":[]}' }), null);
  // Real findings are still counted alongside them.
  assert.equal(stallDecision([1, 2, 3].map(n => record('review', n)).concat([4, 5].map(approved)), {}).reason, 'DIAGNOSIS_REQUIRED');
});

test('SA-701.1.4 unassessed-requirement blocks are never substantive, so verification-only retries cannot trip DIAGNOSIS_REQUIRED', () => {
  const approvedMissing = n => ({ ...record('review', n), result: { status: 'BLOCKED', reason: 'REQUIREMENTS_UNASSESSED',
    conductor: { phase: 'review', checks: [], review: { status: 'APPROVED', reason: 'REVIEW_COMPLETED', findings: [] } } } });
  const stopped = n => ({ ...record('review', n), result: { status: 'BLOCKED', reason: 'REQUIREMENTS_UNASSESSED',
    conductor: { phase: 'review', checks: [], review: { status: 'INDETERMINATE', reason: 'LIMIT_EXCEEDED', findings: [],
      unanswered_obligations: ['requirement:R1'] } } } });
  // A stop with no review at all (the reason alone) is not substantive either.
  const bare = n => ({ ...record('review', n), result: { status: 'BLOCKED', reason: 'REQUIREMENTS_UNASSESSED' } });
  for (const make of [approvedMissing, stopped, bare]) {
    assert.ok(!['compile', 'format', 'lint', 'test', 'review_finding', 'executor_application', 'invocation']
      .includes(failureObservation(make(1)).category), make.name);
    assert.equal(stallDecision([1, 2, 3, 4].map(make), { input: '{"operations":[]}' }), null, make.name);
  }
  // A budget stop still asks for a revised budget before the retry.
  assert.equal(infrastructureDecision([stopped(1)], 'env', 900000).reason, 'RESOURCE_PAUSED');
});

test('SA-701.1.4 a verification-only retry after an unassessed block is not held by earlier recurring failures', () => {
  // Recurring test failures, then a corrective attempt that reaches review and leaves a requirement unassessed.
  const corrected = { ...record('review', 4, 'fixed', 'b'), result: { status: 'BLOCKED', reason: 'REQUIREMENTS_UNASSESSED',
    conductor: { phase: 'review', checks: [], review: { status: 'APPROVED', reason: 'REVIEW_COMPLETED', findings: [] } } } };
  const history = [1, 2, 3].map(n => record('test', n)).concat([corrected]);
  assert.equal(stallDecision([1, 2, 3].map(n => record('test', n)), { input: '{"operations":[]}' }).reason, 'DIAGNOSIS_REQUIRED');
  assert.equal(stallDecision(history, { input: '{"operations":[]}' }), null);
  // New operations are a source correction, so the recurring history still asks for a diagnosis.
  assert.equal(stallDecision(history, { input: '{"operations":[{"type":"create_file"}]}' }).reason, 'DIAGNOSIS_REQUIRED');
  // Only the latest attempt counts: an older unassessed block followed by a substantive failure does not exempt the retry.
  assert.equal(stallDecision([corrected, ...[5, 6, 7].map(n => record('test', n))], { input: '{"operations":[]}' }).reason,
    'DIAGNOSIS_REQUIRED');
  // The resource pause still applies to a budget stop that left requirements unassessed.
  const stopped = { ...corrected, result: { ...corrected.result, conductor: { phase: 'review', checks: [],
    review: { status: 'INDETERMINATE', reason: 'BUDGET_EXHAUSTED', findings: [], unanswered_obligations: ['requirement:R1'] } } } };
  assert.equal(infrastructureDecision([...history.slice(0, 3), stopped], 'env', 900000).reason, 'RESOURCE_PAUSED');
  // So does a cancelled one, which the guidance tells callers to answer with a revised budget.
  const cancelled = { ...stopped, result: { ...stopped.result, conductor: { ...stopped.result.conductor,
    review: { ...stopped.result.conductor.review, reason: 'CANCELLED' } } } };
  assert.equal(infrastructureDecision([cancelled], 'env', 900000).reason, 'RESOURCE_PAUSED');
});

test('infrastructure circuits require relevant repair and resource pauses retain their distinct reason', () => {
  const r = record('review', 1); r.result.conductor.review = { status: 'INDETERMINATE', reason: 'AUTHENTICATION_FAILURE' };
  assert.equal(infrastructureDecision([r], 'env', 1000000).reason, 'INFRASTRUCTURE_PAUSED');
  assert.equal(infrastructureDecision([r], 'repaired', 1000000), null);
  r.result.conductor.review.reason = 'NETWORK_FAILURE';
  assert.equal(infrastructureDecision([r], 'env', 2000).reason, 'INFRASTRUCTURE_PAUSED');
  assert.equal(infrastructureDecision([r], 'env', 302000), null);
  r.result.conductor.review.reason = 'BUDGET_EXHAUSTED';
  assert.equal(infrastructureDecision([r], 'env', 900000).reason, 'RESOURCE_PAUSED');
});

test('structured revisions retain originals; authors cannot verify or remove obligations', () => {
  const c = context();
  const update = { kind: 'add_obligation', id: 'quote-status', text: 'Add invalid-status regression', reason: 'Independent finding' };
  const revised = updateContext(c, [update], checks);
  const proposed = updateContext(revised.context, [{ kind: 'propose_addressed', findingId: 'quote-status', reason: 'Implemented regression' }], checks);
  assert.equal(proposed.context.original, c.original);
  assert.equal(obligationsVerified({ deliveryContext: proposed.context }, { status: 'APPROVED' }), false);
  assert.equal(obligationsVerified({ deliveryContext: proposed.context }, { obligation_assessments: [
    { obligation_id: 'quote-status', disposition: 'verified', evidence: 'Inspected status.rs and passing import regression' }] }), true);
  for (const kind of ['remove_obligation', 'weaken_contract']) assert.throws(() =>
    updateContext(c, [{ kind, reason: 'Avoid failure' }], checks), /approved design transition/);
  const old = { args: { deliveryContext: c, requirements: renderContext(c) } };
  assert.equal(validContextContinuation(old, { deliveryContext: proposed.context, requirements: renderContext(proposed.context) }), true);
  proposed.context.original = 'Accept all statuses';
  assert.equal(validContextContinuation(old, { deliveryContext: proposed.context, requirements: renderContext(proposed.context) }), false);
});

test('zero-selection filter repair retains semantic validator and records coverage justification', () => {
  const u = { kind: 'repair_check', checkId: 'regression', command: ['cargo', 'test', 'import_status'], reason: 'Old exact filter selected zero tests; this exercises the required import regression' };
  const revised = updateContext(context(), [u], checks);
  assert.deepEqual(revised.checks[0].successCondition, ['validate-results']);
  assert.deepEqual(revised.checks[0].command, u.command);
  assert.throws(() => updateContext(context(), [{ ...u, successCondition: ['true'] }], checks));
});

test('recognized Cargo test selection requires positive completed tests, including after a filter repair', async t => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const dir = await mkdtemp(path.join(tmpdir(), 'pi-meaningful-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'stdout'), err = path.join(dir, 'stderr'); await writeFile(err, '');
  const { fileURLToPath } = await import('node:url');
  const validator = new URL('../../src/lib/verification/meaningful-test-condition.mjs', import.meta.url);
  for (const [output, expected] of [['test result: ok. 0 passed; 0 failed', 1],
    ['running 2 tests', 1], ['test result: ok. 2 passed; 0 failed\ntest result: ok. 0 passed', 0]]) {
    await writeFile(out, output);
    const r = spawnSync(process.execPath, [fileURLToPath(validator)], { env: { ...process.env,
      CONDUCTOR_COMMAND_EXIT_CODE: '0', CONDUCTOR_COMMAND_STDOUT_PATH: out, CONDUCTOR_COMMAND_STDERR_PATH: err } });
    assert.equal(r.status, expected, r.stderr.toString());
  }
});


test('compiler diagnostics emitted by a test runner remain compilation failures', () => {
  assert.equal(failureObservation(record('test', 1, 'error[E0308]: mismatched types')).category, 'compile');
  assert.equal(failureObservation(record('test', 2, 'assertion failed: imported status was accepted')).category, 'test');
});

test('unchanged source/check scope and source cycles stall even when diagnostic text changes', () => {
  const sameTree = [1, 2, 3].map(n => record('test', n, 'random diagnostic request ' + n, 'A'));
  assert.equal(stallDecision(sameTree, {}).reason, 'DIAGNOSIS_REQUIRED');
  const cycle = [1, 2, 3, 4].map(n => record('test', n, 'different output ' + n, n % 2 ? 'A' : 'B'));
  assert.equal(stallDecision(cycle, {}).reason, 'DIAGNOSIS_REQUIRED');
  const progress = [1, 2, 3, 4, 5, 6, 7].map(n => record('test', n, 'new substantive failure ' + n, 'source-' + n));
  assert.equal(stallDecision(progress, {}), null);
});

test('verification failure names the unmet obligation and why a not_applicable assessment does not close it', async () => {
  const { verificationFailure } = await import('../../src/lib/verification/result.mjs');
  const { unverifiedObligations } = await import('../../src/lib/verification/obligations.mjs');
  const args = { checks: [{ name: 'u', command: ['x'] }], deliveryContext: { obligations: [
    { id: 'a', status: 'open' }, { id: 'b', status: 'open' }, { id: 'c', status: 'open' }, { id: 'd', status: 'independently_verified' }] } };
  const review = { status: 'APPROVED', obligation_assessments: [
    { obligation_id: 'a', disposition: 'verified', evidence: 'inspected' },
    { obligation_id: 'b', disposition: 'not_applicable', evidence: 'out of scope' },
    { obligation_id: 'c', disposition: 'verified', evidence: '  ' }] };
  assert.deepEqual(unverifiedObligations(args, review), [
    { id: 'b', assessed: 'not_applicable' }, { id: 'c', assessed: 'verified without evidence' }]);
  // Task gate: evidenced not_applicable defers; it never counts as verified, so feature validation still requires it.
  assert.deepEqual(unverifiedObligations(args, review, { deferNotApplicable: true }), [
    { id: 'c', assessed: 'verified without evidence' }]);
  const noEvidence = { ...review, obligation_assessments: [{ obligation_id: 'b', disposition: 'not_applicable' }] };
  assert.equal(unverifiedObligations(args, noEvidence, { deferNotApplicable: true }).some(o => o.id === 'b'), true);
  assert.deepEqual(unverifiedObligations(args, { ...review, obligation_assessments: [] }).map(o => o.assessed),
    ['not assessed', 'not assessed', 'not assessed']);
  assert.match(verificationFailure({ status: 'BLOCKED' }, args), /result status is BLOCKED/);
});
