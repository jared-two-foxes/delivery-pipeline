// The host supplies session creation. Only a persisted checkpoint advances the loop.
export async function implementNext({ inspect, runTask, max }) {
  const completed = [];
  let { state, action } = await inspect();
  while (completed.length < max) {
    if (action.kind !== 'implement-issue') return { stopped: 'next-action', action, completed };
    const task = { featureId: state.featureId, taskId: action.taskId, designRef: state.designRef };
    await runTask(task);
    const next = await inspect();
    if (!next.state || next.state.instanceId !== state.instanceId ||
        next.state.featureId !== state.featureId || next.state.designRef !== state.designRef)
      throw new Error('Feature changed during task execution');
    const issue = next.state.issues.find(t => t.id === task.taskId);
    if (issue?.status !== 'completed' || !issue.checkpoint)
      return { stopped: 'not-completed', task, status: issue?.status === 'completed'
        ? 'awaiting checkpoint' : issue?.status ?? 'missing', completed };
    completed.push(task.taskId);
    ({ state, action } = next);
  }
  return { stopped: 'max-reached', completed };
}
