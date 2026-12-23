import { stopForAction } from './contract.mjs';

/**
 * The host supplies session creation. Only a persisted checkpoint advances the loop.
 * @param {{inspect:()=>Promise<{state:ReturnType<typeof import('./engine.mjs').deliveryState>|null,
 *   action:import('./contract.mjs').DeliveryAction}>,
 *   runTask:(task:import('./contract.mjs').Task)=>Promise<void|{cancelled:boolean}>,
 *   max:number, signal?:AbortSignal}} options
 * @returns {Promise<import('./contract.mjs').ExecutionOutcome>}
 */
export async function implementNext({ inspect, runTask, max, signal }) {
  const completed = [];
  /** @type {'inspect'|'execute'|'reconcile'} */
  let stage = 'inspect';
  let task;
  try {
    signal?.throwIfAborted();
    let { state, action } = await inspect();
    while (completed.length < max) {
      signal?.throwIfAborted();
      if (action.kind !== 'implement-issue') return stopForAction(action, completed);
      if (!state || !action.taskId) throw new Error('Missing issue identity');
      task = { featureId: state.featureId, taskId: action.taskId, designRef: state.designRef };
      stage = 'execute';
      const session = await runTask(task);
      if (session && session.cancelled)
        return { kind: 'interrupted', reason: 'cancelled', task, completed };
      signal?.throwIfAborted();
      stage = 'reconcile';
      const next = await inspect();
      signal?.throwIfAborted();
      if (!next.state || next.state.instanceId !== state.instanceId ||
          next.state.featureId !== state.featureId || next.state.designRef !== state.designRef)
        throw new Error('Feature changed during task execution');
      const issue = next.state.issues.find(t => t.id === task.taskId);
      if (issue?.status !== 'completed' || !issue.checkpoint) {
        if (next.action.kind === 'request-input' || next.action.kind === 'await-approval')
          return stopForAction(next.action, completed);
        return { kind: 'interrupted', reason: 'incomplete', task, action: next.action,
          status: issue?.status === 'completed' ? 'awaiting checkpoint' : issue?.status ?? 'missing', completed };
      }
      completed.push(task.taskId);
      ({ state, action } = next);
    }
    return { kind: 'limit', completed };
  } catch (error) {
    if (signal?.aborted) return { kind: 'interrupted', reason: 'cancelled', task, completed };
    return { kind: 'failed', stage, task, completed,
      message: error instanceof Error ? error.message : String(error) };
  }
}
