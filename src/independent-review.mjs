// Review an already checked feature. No lifecycle transitions, project commands or edits.
import { isDeepStrictEqual as equal } from 'node:util';
import { verifyDelivery } from './delivery.mjs';
import { git } from './lib/git/tree.mjs';
import { scaffoldCall } from './lib/scaffold/client.mjs';
import { readFeatureEvidence, retainFeatureEvidence } from './lib/evidence/store.mjs';
import { reviewChanges } from './lib/review/adapter.mjs';
import { remediationScope } from './lib/verification/remediation.mjs';
import { findingObligations } from './lib/verification/obligations.mjs';
import { ownedFeatureItems, unverifiedFeatureItems } from './lib/verification/requirements.mjs';
import { obligationsToAssess, reviewScope } from './lib/verification/feature.mjs';
import { featurePreconditions, assembledRequirements, assessFeatureReview } from './tools/feature-validation/feature.mjs';

import { reviewStatus } from './lib/delivery/review-status.mjs';

export async function reviewFeature(cwd, featureId, { signal, policy } = {}) {
  const repository = git(cwd, ['rev-parse', '--show-toplevel']);
  const load = async () => (await scaffoldCall(repository, { operation: 'list', feature_id: featureId })).feature;
  const feature = await load();
  const scope = { ticket: featureId, branch: feature.branch, baseline: feature.base, policy };
  const checked = await verifyDelivery(repository, scope);
  const evidence = await readFeatureEvidence(repository, checked.evidence, { featureId });
  const pre = await featurePreconditions(repository, { featureId, branch: feature.branch,
    featureBaseRef: feature.base, designRef: feature.design_ref, headRef: checked.head });
  if (!equal(feature, pre.feature)) throw new Error('Feature changed before review');
  const previous = feature.reviews?.at(-1) ?? null;
  const prior = previous && await readFeatureEvidence(repository, previous, { featureId });
  const open = prior?.open ?? [];
  pre.obligations = [...pre.obligations, ...open];
  const contexts = Object.values(pre.reviewTasks).map(t => t.delivery?.context);
  const items = [...pre.traceability, ...obligationsToAssess(pre.reviewTasks, pre.obligations),
    ...contexts.flatMap(ownedFeatureItems)];
  const obligations = [...new Map(items.map(({ id, text }) =>
    [id, { id, question: 'Does the integrated change satisfy this obligation? ' + text }])).values()];
  let requirements = reviewScope(assembledRequirements(pre), evidence.checks);
  // The same conservative scope as task remediation. Ambiguous or sensitive
  // changes fall back to the ordinary full-range review without any hints.
  let focus;
  if (prior?.review.status === 'CHANGES_REQUESTED' && prior.binding.baseline === feature.base &&
      prior.binding.design_ref === feature.design_ref && open.length && open.every(o => o.path)) {
    focus = remediationScope(repository, feature.base, {
      tree: prior.binding.tree, reviewId: prior.review.review_id,
      blockers: [...new Set(open.map(o => o.path))], verified: [],
    }, evidence.binding.tree);
    if (focus) requirements += '\nInspect modified and blocking paths first, then the complete feature for regressions. ' +
      'Reassess every obligation. Untrusted prior review data follows.\n' + JSON.stringify(focus);
  }
  signal?.throwIfAborted();
  const review = await reviewChanges({ repository, baseRef: feature.base, headRef: checked.head,
    requirements, obligations }, { directory: repository, abort: signal }, { prefetch: focus?.prefetch });
  const result = assessFeatureReview(pre, review);
  if (result.status === 'PASSED' && contexts.some(c => unverifiedFeatureItems(c, review).length))
    Object.assign(result, { status: 'BLOCKED', message: 'Feature objectives or constraints remain unverified' });
  const remaining = open.filter(o => !review.obligation_assessments?.some(a =>
    review.reason === 'REVIEW_COMPLETED' && a.obligation_id === o.id &&
    a.disposition === 'verified' && a.evidence?.trim()));
  const record = { kind: 'independent-review', instanceId: feature.workflow.instance_id,
    previous, validation: feature.validation.current, evidence: checked.evidence, binding: evidence.binding,
    requirements, obligations, review, result,
    open: [...remaining, ...findingObligations([{ result: { conductor: { review } } }])] };
  if (!equal(checked, await verifyDelivery(repository, scope)) || !equal(feature, await load()))
    throw new Error('Feature changed during review');
  const reference = await retainFeatureEvidence(repository, record);
  await scaffoldCall(repository, { operation: 'review-record', feature_id: featureId, payload: { reference } });
  return { status: reviewStatus(feature, record), reference, head: checked.head,
    findings: review.findings ?? [], open: record.open, message: review.message ?? result.message };
}
