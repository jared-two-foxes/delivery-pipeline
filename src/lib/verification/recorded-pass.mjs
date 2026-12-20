import { digest } from '../evidence/store.mjs';
import { meaningful, reviewScope } from './feature.mjs';
import { validateReviewResult } from '../review/adapter.mjs';
import { isDeepStrictEqual as equal } from 'node:util';
import { requireCurrentFeatureReceipt } from './feature-instance.mjs';

const requireValue = (ok, message) => { if (!ok) throw new Error(message); };

// The pipeline owns verification policy regardless of the command runner.
// For historical completions the issuer may be absent from the attempt.
export const TASK_ISSUER = 'delivery-pipeline';

export function requireRecordedPass(feature, binding, reference, record, { completed = true } = {}) {
  requireCurrentFeatureReceipt(feature, record);
  const task = feature.tasks?.[binding.taskId];
  const attempt = task?.attempts?.at(-1);
  requireValue(feature.id === binding.featureId && feature.design_ref === binding.designRef &&
    equal(record.task, binding) && attempt?.receipt === reference && attempt.status === 'PASSED' &&
    attempt.attempt === record.attempt && attempt.base === record.args.baseRef &&
    attempt.tree === record.after.tree && (!Object.hasOwn(attempt, 'issuer') || attempt.issuer === TASK_ISSUER),
  'Missing or mismatched latest verified attempt');
  if (!completed) return;
  const evidence = task.history.at(-1)?.evidence;
  requireValue(task.status === 'completed' && evidence?.reference === reference &&
    evidence.result === 'PASSED' && evidence.feature_id === feature.id && evidence.task_id === task.id &&
    (attempt.issuer ? evidence.source === attempt.issuer : ['conductor', TASK_ISSUER].includes(evidence.source)),
  'Scaffold must record completion with matching verified evidence');
}

// Approval may happen after a merge, on a different branch. Verify the retained
// result against the exact ledger snapshot without consulting the working tree.
export function requireFeaturePass(feature, finished, record) {
  const result = finished.result;
  const checksOnly = result.schema === 'pi.feature-checks/v1';
  const plan = record.plan;
  requireValue((checksOnly || result.schema === 'pi.feature-validation/v1') &&
    result.status === 'PASSED' && record.result?.schema === result.schema && record.result.status === 'PASSED' &&
    result.binding.feature_id === feature.id && result.binding.design_ref === feature.design_ref &&
    result.binding.branch === feature.branch && result.binding.baseline === feature.base &&
    result.binding.head === feature.head && result.binding.task_revision === feature.task_revision &&
    record.before.head === result.binding.head && record.after.head === result.binding.head &&
    record.before.tree === result.binding.tree && record.after.tree === result.binding.tree &&
    record.before.digest === record.after.digest && record.after.clean && !record.after.bookkeepingVisible &&
    record.attemptId === finished.attempt_id && equal(record.binding, result.binding) &&
    equal(record.tasks, feature.tasks) && equal(record.checks, result.checks) &&
    equal(record.review, result.review) && digest(JSON.stringify(plan)) === result.binding.plan_digest &&
    plan.checks[0]?.name === 'build' && plan.checks[1]?.name === 'test' &&
    record.checks.length === plan.checks.length && record.checks.every((check, i) =>
      equal(check.definition, plan.checks[i]) && check.name === check.definition.name &&
      check.meaningful === true && meaningful(check.definition, check)),
  'Current result does not match retained feature verification');
  if (checksOnly) {
    requireValue(record.review === null && plan.review === null, 'Unexpected review on checks-only result');
  } else {
    const review = validateReviewResult(record.review, 0);
    requireValue(review.status === 'APPROVED' && review.reason === 'REVIEW_COMPLETED' && review.review_id &&
      review.baseRef === result.binding.baseline &&
      review.headRef === result.binding.head && review.model === plan.review.model &&
      review.requirementsDigest === digest(reviewScope(record.requirements, record.checks)),
    'Retained independent feature review mismatch');
  }
}
