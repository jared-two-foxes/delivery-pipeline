import { dispatchDelivery } from './lib/delivery/loop.mjs';
// Public delivery API. Consumers need no ledger or receipt parsers.
import { isDeepStrictEqual as equal } from 'node:util';
import { deliveryState, nextAction } from './lib/delivery/engine.mjs';
import { verifyWorkspace } from './lib/delivery/workspace.mjs';
import { requireFeaturePass } from './lib/verification/recorded-pass.mjs';
import { readFeatureEvidence } from './lib/evidence/store.mjs';
import { retainedDecisions } from './lib/evidence/operator-decisions.mjs';
import { git } from './lib/git/tree.mjs';
import { featurePreconditions } from './tools/feature-validation/feature.mjs';
import { scaffoldFeatureOrNull, scaffoldTasks } from './tools/scaffold/adapter.mjs';

const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
const root = cwd => git(cwd, ['rev-parse', '--show-toplevel']);
const matches = (feature, scope) => feature?.id === scope.ticket &&
  feature.branch === scope.branch && feature.base === scope.baseline;

export async function inspectDelivery(cwd, featureId, { signal, question } = {}) {
  signal?.throwIfAborted();
  const repository = root(cwd);
  const feature = await scaffoldFeatureOrNull(repository, featureId);
  let state = feature && deliveryState(feature);
  let action = nextAction(state, { question });
  if (action.kind === 'select-issue') {
    const selected = await scaffoldTasks({ operation: 'select', feature_id: featureId },
      { directory: repository, abort: signal });
    requireValue(selected.ok, selected.message);
    requireValue(equal(feature, await scaffoldFeatureOrNull(repository, featureId)),
      'Delivery state changed during selection. Inspect again.');
    state = deliveryState(feature, selected.data.context?.issue.id ?? null);
    action = nextAction(state);
    if (action.kind === 'select-issue') throw new Error('Issue selection did not yield a decision');
  }
  signal?.throwIfAborted();
  return { schema: 'delivery.progress/v1', featureId, state, action };
}

/**
 * @returns {Promise<import('./lib/delivery/contract.mjs').DeliveryResult>}
 */
export async function verifyDelivery(cwd, { ticket, branch, baseline }, expectedState) {
  const repository = root(cwd);
  const head = git(repository, ['rev-parse', 'HEAD']);
  requireValue(head !== baseline, 'Delivery incomplete for ' + ticket +
    ': HEAD is still at baseline ' + baseline + '. No result can be published.');
  return verifyWorkspace(repository, branch, head, async () => {
    const feature = await scaffoldFeatureOrNull(repository, ticket);
    if (expectedState) requireValue(feature && equal(expectedState, deliveryState(feature)),
      'Delivery changed before verification. Inspect again.');
    requireValue(matches(feature, { ticket, branch, baseline }) &&
      feature.head === head && nextAction(deliveryState(feature)).kind === 'verify-result' &&
      ['checked', 'verified'].includes(feature.validation.status),
    'No current passing validation at the configured branch and checkout HEAD');
    const finished = feature.validation.history.findLast(event =>
      event.event === 'finished' && event.attempt_id === feature.validation.current);
    const evidence = finished.result.reference;
    const record = await readFeatureEvidence(repository, evidence, { featureId: ticket });
    requireFeaturePass(feature, finished, record);
    const pre = await featurePreconditions(repository, {
      featureId: ticket, designRef: feature.design_ref, featureBaseRef: baseline, headRef: head, branch,
    });
    requireValue(equal(feature, pre.feature) && pre.before.tree === record.binding.tree &&
      equal(feature, await scaffoldFeatureOrNull(repository, ticket)), 'Delivery changed during verification');
    /** @type {import('./lib/delivery/contract.mjs').DeliveryResult} */
    const result = { schema: 'delivery.result/v1', ticket, branch, baseline, head, status: feature.validation.status,
      evidence, checks: record.checks.map(check => ({ name: check.name, exitCode: check.exit_code })) };
    return { before: pre.before, result };
  });
}

// Expose only the identity and one decision to interactive hosts.
export async function deliveryProgress(cwd, featureId, options = {}) {
  const { schema, state, action } = await inspectDelivery(cwd, featureId, options);
  /** @type {{schema:string, featureId:string, instanceId?:string, designRef?:string,
   * revision?:number, action:import('./lib/delivery/contract.mjs').ProgressAction}} */
  const progress = { schema, featureId, instanceId: state?.instanceId,
    designRef: state?.designRef, revision: state?.revision, action };
  if (action.kind === 'verify-result') {
    const result = await verifyDelivery(cwd, { ticket: featureId, branch: state.branch, baseline: state.baseline }, state);
    options.signal?.throwIfAborted();
    progress.action = { kind: 'complete', result };
  }
  return progress;
}

export async function workerStep(cwd, scope, { revision = false } = {}) {
  const { state, action } = await inspectDelivery(cwd, scope.ticket);
  const head = git(cwd, ['rev-parse', 'HEAD']);
  if (!state) requireValue(head === scope.baseline, 'Existing commits have no compatible Scaffold feature');
  else requireValue(state.branch === scope.branch && state.baseline === scope.baseline,
    'Existing feature has a different branch or baseline');
  if (['prepare-design', 'await-approval'].includes(action.kind))
    return { stage: 'prepare', skill: 'init-feature', objective: 'Prepare or resume the design from the requirements supplied below.' };
  if (!revision && action.kind === 'verify-result' && state.head === head)
    return { stage: 'verify' };
  return { stage: 'execute', skill: 'feature-delivery',
    objective: revision
      ? 'Address the supplied revision before final checks, even if an earlier result is current.'
      : 'Continue the prepared feature and run final checks. Next action ' + action.kind + '.' };
}

export async function lastCheckpoint(cwd, scope) {
  const feature = await scaffoldFeatureOrNull(cwd, scope.ticket);
  return matches(feature, scope) ? feature.history?.findLast(segment => segment.kind === 'checkpoint')?.commit : undefined;
}

export async function acknowledgedDecisions(cwd, scope, references) {
  return retainedDecisions(cwd, await scaffoldFeatureOrNull(cwd, scope.ticket), scope, references);
}

// Only explicit host handlers can perform work. Verification stays engine-owned.
export function runDelivery(cwd, featureId, { handlers = {}, max = 1, signal, question } = {}) {
  return dispatchDelivery({
    handlers, max, signal,
    inspect: () => inspectDelivery(cwd, featureId, { signal, question }),
    verify: state => verifyDelivery(cwd, {
      ticket: featureId, branch: state.branch, baseline: state.baseline,
    }, state),
  });
}
