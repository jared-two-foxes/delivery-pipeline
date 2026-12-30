import { reviewStatus } from './lib/delivery/review-status.mjs';
import { executionContext } from './lib/delivery/context.mjs';
import { measureRun, timed } from './lib/delivery/metrics.mjs';
import { latestIssueAttempt } from './lib/verification/issue-handoff.mjs';
import { decideStep, dispatchDelivery, implementNext } from './lib/delivery/loop.mjs';
// Public delivery API. Consumers need no ledger or receipt parsers.
import { isDeepStrictEqual as equal } from 'node:util';
import { deliveryState, nextAction } from './lib/delivery/engine.mjs';
import { authorizedFeatureChecks } from './tools/feature-validation/tools.mjs';
import { finalizeVerifiedTask } from './tools/execution-recovery/checkpoint-recovery.mjs';
import { deliveryPolicy, enforcePolicy } from './lib/delivery/policy.mjs';
export { parseDeliveryPolicy } from './lib/delivery/policy.mjs';
import { previewSession, sessionHandlers } from './lib/delivery/sessions.mjs';
import { withInflightAttempt } from './lib/delivery/recovery.mjs';
import { verifyWorkspace } from './lib/delivery/workspace.mjs';
import { planFor } from './lib/verification/feature.mjs';
import { requireFeaturePass } from './lib/verification/recorded-pass.mjs';
import { readEvidence, readFeatureEvidence } from './lib/evidence/store.mjs';
import { retainedDecisions } from './lib/evidence/operator-decisions.mjs';
import { git } from './lib/git/tree.mjs';
import { featurePreconditions } from './tools/feature-validation/feature.mjs';
import { scaffoldFeatureOrNull, scaffoldFeatures, scaffoldTasks } from './tools/scaffold/adapter.mjs';

const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
const root = cwd => git(cwd, ['rev-parse', '--show-toplevel']);
const matches = (feature, scope) => feature?.id === scope.ticket &&
  feature.branch === scope.branch && feature.base === scope.baseline;

export async function inspectDelivery(cwd, featureId, { signal, question, includeSession } = {}) {
  signal?.throwIfAborted();
  const repository = root(cwd);
  const feature = await scaffoldFeatureOrNull(repository, featureId);
  let state = feature && deliveryState(feature);
  if (state?.issues.some(issue => issue.inflight)) {
    state = await withInflightAttempt(state, reference => readEvidence(repository, reference, { featureId }));
    requireValue(equal(feature, await scaffoldFeatureOrNull(repository, featureId)),
      'Delivery state changed during recovery inspection. Inspect again.');
  }
  let capsule;
  let action = nextAction(state, { question });
  if (action.kind === 'select-issue') {
    const selected = await scaffoldTasks({ operation: 'select', feature_id: featureId },
      { directory: repository, abort: signal });
    requireValue(selected.ok, selected.message);
    requireValue(equal(feature, await scaffoldFeatureOrNull(repository, featureId)),
      'Delivery state changed during selection. Inspect again.');
    capsule = selected.data.context;
    state = { ...state, selectedId: capsule?.issue.id ?? null };
    action = nextAction(state);
    if (action.kind === 'select-issue') throw new Error('Issue selection did not yield a decision');
  }
  signal?.throwIfAborted();
  const snapshot = { schema: 'delivery.progress/v1', featureId, state, action };
  const reference = feature?.reviews?.at(-1);
  if (reference) {
    const record = await readFeatureEvidence(repository, reference, { featureId });
    const status = git(repository, ['rev-parse', 'HEAD']) === feature.head
      ? reviewStatus(feature, record) : 'outdated';
    snapshot.assessment = { reference, status };
  }
  if (!includeSession || ['blocked', 'request-input', 'await-approval', 'accepted', 'verify-result'].includes(action.kind)) return snapshot;
  // Reuse Scaffold's selection response. Only active issues need a separate scoped read.
  const context = await timed('stages', 'context', async () => {
    const issue = state?.issues.find(item => item.id === action.taskId);
    let previous;
    if (issue && !capsule) {
      const scoped = await scaffoldTasks({ operation: 'issue', feature_id: featureId, task_id: issue.id },
        { directory: repository, abort: signal });
      requireValue(scoped.ok, scoped.message);
      capsule = scoped.data.context;
      if (issue.receipt && !issue.inflight && !issue.passed) {
        previous = await latestIssueAttempt(repository, { featureId, taskId: issue.id, designRef: state.designRef });
      }
      requireValue(equal(feature, await scaffoldFeatureOrNull(repository, featureId)),
        'Delivery changed during context preparation');
    }
    signal?.throwIfAborted();
    return executionContext(state, action, capsule, previous);
  });
  return { ...snapshot, context };
}

/**
 * @returns {Promise<import('./lib/delivery/contract.mjs').DeliveryResult>}
 */
export async function verifyDelivery(cwd, { ticket, branch, baseline, policy }, expectedState) {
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
    if (policy !== undefined) {
      const approved = deliveryPolicy(policy);
      requireValue(![approved.defaultBranch, ...approved.protectedBranches].includes(branch),
        'Delivery policy protects this branch');
      const expected = planFor({ ...approved, featureId: ticket, designRef: feature.design_ref,
        branch, featureBaseRef: baseline, headRef: head }, { review: false });
      requireValue(equal(expected.checks, record.plan.checks), 'Retained checks differ from delivery policy');
    }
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

// Hosts that run sessions outside this process receive a single decision.
// No caller-supplied handlers may run through a read-only adapter.
async function hostStep(cwd, featureId, { signal, question, includeSession } = {}, verify = undefined) {
  const snapshot = await inspectDelivery(cwd, featureId, { signal, question, includeSession });
  const outcome = await decideStep(snapshot, { verify, signal });
  if (outcome.kind === 'complete')
    return { ...snapshot, action: { kind: 'complete', result: outcome.result } };
  if (!('action' in outcome)) throw new Error('Unexpected delivery stop: ' + outcome.kind);
  return { ...snapshot, action: outcome.action };
}

export async function deliveryProgress(cwd, featureId, options = {}) {
  const { schema, state, action, context } = await hostStep(cwd, featureId, options, verifier(cwd, featureId));
  const session = options.includeSession && previewSession({ featureId, state, action, context });
  return { schema, featureId, ...(session ? { session } : {}), instanceId: state?.instanceId,
    designRef: state?.designRef, revision: state?.revision, action };
}

// Pi owns fresh sessions. Feature discovery and ledger reads stay in delivery.
export async function runImplementation(cwd, { featureId, max = 1, runTask, signal, onMetrics }) {
  return measureRun(onMetrics, async () => {
    if (signal?.aborted) return { kind: 'interrupted', reason: 'cancelled', completed: [] };
    if (featureId === undefined) {
      const features = await scaffoldFeatures(root(cwd));
      const ids = features.map(f => f.id ?? f.feature_id).filter(Boolean);
      requireValue(ids.length === 1, ids.length
        ? 'Several features are open (' + ids.join(', ') + '), pass the feature id'
        : 'No open Scaffold feature');
      featureId = ids[0];
    }
    return implementNext({ inspect: () => inspectDelivery(cwd, featureId, { signal, includeSession: true }), max, runTask, signal });
  });
}

export async function workerStep(cwd, scope, { revision = false } = {}) {
  // The worker must process revisions before it asks for final verification.
  const { state, action } = await hostStep(cwd, scope.ticket);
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

function verifier(cwd, ticket, policy) {
  return state => verifyDelivery(cwd, { ticket, branch: state.branch, baseline: state.baseline, policy }, state);
}

// Only explicit host handlers can perform work. Verification stays engine-owned.
export function runDelivery(cwd, featureId, { handlers = {}, max = 1, signal, question, retryFrom, scope, policy, includeSession = false, onAction, onMetrics } = {}) {
  if (policy !== undefined) {
    policy = deliveryPolicy(policy);
    handlers = enforcePolicy(policy, handlers);
  }
  return dispatchDelivery({
    handlers, max, signal, retryFrom, onAction, onMetrics,
    inspect: async () => {
      const snapshot = await inspectDelivery(cwd, featureId, { signal, question, includeSession });
      if (policy) {
        const branch = git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
        requireValue(!snapshot.state || snapshot.state.branch === branch, 'Delivery checkout changed branch');
        requireValue(![policy.defaultBranch, ...policy.protectedBranches].includes(branch),
          'Delivery policy protects this branch');
      }
      if (scope) requireValue(scope.ticket === featureId && snapshot.state?.branch === scope.branch &&
        snapshot.state.baseline === scope.baseline &&
        git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']) === scope.branch,
      'Delivery checkout does not match the requested worker scope');
      return snapshot;
    },
    verify: verifier(cwd, featureId, policy),
  });
}

// Shared adapter for Pi commands and worker subprocesses. A worker starts
// with a prepared feature and must never initialize a replacement graph.
export function runDeliverySessions(cwd, featureId, { startSession, scope, max = 20, signal, question, retryFrom, checks, branchPolicy, policy, onAction, onMetrics }) {
  requireValue(typeof startSession === 'function' && featureId, 'A feature ID and session host are required');
  if (policy !== undefined) {
    requireValue(!checks && !branchPolicy, 'Use a single delivery policy');
    policy = deliveryPolicy(policy);
    const { buildCommand, testCommand, testSuccessPattern, defaultBranch, protectedBranches } = policy;
    checks = { buildCommand, testCommand, testSuccessPattern };
    branchPolicy = { defaultBranch, protectedBranches };
  }
  const handlers = sessionHandlers(startSession, branchPolicy, checks);
  if (scope) delete handlers['prepare-design'];
  // Only an embedding host can supply approved commands and protection policy.
  // Always take identity and history from the inspected feature.
  if (checks) handlers['validate-feature'] = async ({ binding }) => {
    const outcome = await authorizedFeatureChecks({ ...checks, ...binding, featureId }, { cwd, signal });
    requireValue(outcome.status === 'PASSED', outcome.message ?? 'Feature checks ' + outcome.status);
  };
  if (branchPolicy) handlers.checkpoint = async ({ binding, task, recovery }) => {
    requireValue(recovery?.kind === 'checkpoint', 'A passing task receipt is required');
    const outcome = await finalizeVerifiedTask({
      task, evidenceRef: recovery.reference, branch: binding.branch, featureBaseRef: binding.featureBaseRef,
      defaultBranch: branchPolicy.defaultBranch, protectedBranches: branchPolicy.protectedBranches,
    }, { directory: cwd, abort: signal });
    requireValue(outcome.ok, outcome.message ?? 'Checkpoint recovery failed');
  };
  return runDelivery(cwd, featureId, { handlers, scope, policy, max, signal, question, retryFrom, includeSession: true, onAction, onMetrics });
}
