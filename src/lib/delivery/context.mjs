// Prefer whole contracts. Truncating a criterion or command could change its meaning.
const MAX_BYTES = 24 * 1024;
const fits = value => Buffer.byteLength(JSON.stringify(value)) <= MAX_BYTES;

export function executionContext(state, action, capsule, previous) {
  const context = {
    schema: 'delivery.context/v1', action: action.kind,
    ...(state && { instanceId: state.instanceId, revision: state.revision, phase: state.phase,
      branch: state.branch, baseline: state.baseline, head: state.head, designRef: state.designRef }),
  };
  if (!action.taskId) return context;
  if (!state || capsule?.issue?.id !== action.taskId || capsule.feature?.id !== state.featureId ||
      capsule.feature.task_revision !== state.revision || capsule.feature.design_ref !== state.designRef ||
      capsule.feature.branch !== state.branch)
    throw new Error('Scoped issue context changed during delivery inspection');
  const { issue, requirements, inherited_constraints, prerequisites, ancestors, children } = capsule;
  const scoped = { issue, requirements, inherited_constraints, prerequisites, ancestors, children };
  if (fits(scoped)) context.scope = scoped;
  else context.lookup = { tool: 'scaffold_tasks', operation: 'issue', feature_id: state.featureId, task_id: action.taskId };
  if (previous) context.previous = fits(previous) ? previous : { details: previous.details };
  return context;
}
