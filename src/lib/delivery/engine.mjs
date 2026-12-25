import { approved } from '../authorization/feature.mjs';

// Pure projection. Scaffold selects eligible issues and owns every durable transition.
export function deliveryState(feature, selectedId) {
  const tasks = Object.values(feature.tasks);
  const { validation = {}, workflow } = feature;
  const finished = validation.current && validation.history?.findLast(entry =>
    entry.event === 'finished' && entry.attempt_id === validation.current);
  const binding = finished?.result.binding;
  const current = ['verified', 'checked', 'accepted'].includes(validation.status) &&
    finished?.result.status === 'PASSED' && binding?.head === feature.head &&
    binding.branch === feature.branch && binding.baseline === feature.base &&
    binding.task_revision === feature.task_revision && binding.design_ref === feature.design_ref &&
    binding.feature_id === feature.id;
  return {
    featureId: feature.id, instanceId: workflow.instance_id, designRef: feature.design_ref,
    revision: feature.task_revision, branch: feature.branch, baseline: feature.base, head: feature.head,
    phase: workflow.phase, approved: Boolean(feature.direction_scope) && approved(feature),
    validation: validation.status, validationAttempt: validation.current, validationEvidence: finished?.result?.reference, current, selectedId,
    issues: tasks.map(task => ({
      id: task.id, status: task.status, checkpoint: task.checkpoint?.commit,
      suspended: Boolean(task.suspension && !task.suspension.handoff),
      suspensionRef: task.suspension?.reference, handoff: task.suspension?.handoff,
      head: task.delivery?.head, receipt: task.attempts?.at(-1)?.receipt,
      attemptStatus: task.attempts?.at(-1)?.status,
      inflight: task.delivery?.inflight, attempt: task.attempts?.at(-1)?.attempt,
      passed: task.attempts?.at(-1)?.status === 'PASSED',
    })),
  };
}

// A suggested action never authorizes execution, approval, or publication.
/**
 * @param {ReturnType<typeof deliveryState>|null} state
 * @param {{question?:string}} options
 * @returns {import('./contract.mjs').DeliveryAction | {kind:'select-issue'}}
 */
export function nextAction(state, { question } = {}) {
  if (question) return { kind: 'request-input', question };
  if (!state) return { kind: 'prepare-design', reason: 'missing-feature' };
  if (state.phase === 'design') return { kind: 'prepare-design', reason: 'unfinished-design' };
  if (state.phase !== 'implement' || !state.issues.length) return { kind: 'blocked', reason: 'invalid-graph' };
  if (!state.approved) return { kind: 'await-approval' };
  const issue = (kind, task) => ({ kind, taskId: task.id });
  const pending = state.issues.filter(t => t.status === 'completed' && !t.checkpoint);
  const active = state.issues.filter(t => t.status === 'in_progress');
  if (active.length + pending.length > 1) return { kind: 'blocked', reason: 'conflicting-work' };
  if (pending.length) return issue('checkpoint', pending[0]);
  if (active.length) {
    const task = active[0];
    if (task.inflight || task.passed) return issue('recover-attempt', task);
    return issue('resume-issue', task);
  }
  if (state.issues.every(t => t.status === 'completed')) {
    if (state.validation === 'validating') return { kind: 'recover-validation' };
    if (state.validation === 'accepted' && state.current) return { kind: 'accepted' };
    if (['failed', 'blocked'].includes(state.validation))
      return { kind: 'blocked', reason: 'validation-' + state.validation };
    return { kind: state.current ? 'verify-result' : 'validate-feature' };
  }
  if (state.selectedId === undefined) return { kind: 'select-issue' };
  const selected = state.issues.find(t => t.id === state.selectedId);
  if (selected && ['pending', 'decomposed'].includes(selected.status) && !selected.suspended)
    return issue('implement-issue', selected);
  const suspended = state.issues.find(t => t.suspended && t.status !== 'completed');
  if (suspended) return issue('resume-issue', suspended);
  const blocked = state.issues.find(t => ['blocked', 'failed'].includes(t.status));
  return { kind: 'blocked', reason: blocked?.status ?? 'no-eligible-issue',
    ...(blocked && { taskId: blocked.id }) };
}
