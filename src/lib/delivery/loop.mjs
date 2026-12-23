import { stopForAction } from './contract.mjs';

/**
 * The host supplies session creation. Only a persisted checkpoint advances the loop.
 * @param {{inspect:()=>Promise<{state:ReturnType<typeof import('./engine.mjs').deliveryState>|null,
 *   action:import('./contract.mjs').DeliveryAction}>,
 *   runTask:(task:import('./contract.mjs').Task)=>Promise<void|{cancelled:boolean}>,
 *   max:number, signal?:AbortSignal}} options
 * @returns {Promise<import('./contract.mjs').ExecutionOutcome>}
 */
export function implementNext({ inspect, runTask, max, signal }) {
  return dispatchDelivery({ inspect, max, signal,
    handlers: { 'implement-issue': ({ task }) => runTask(task) } });
}

const executable = new Set(['prepare-design', 'implement-issue', 'resume-issue',
  'recover-attempt', 'checkpoint', 'validate-feature', 'recover-validation']);

// Single-step hosts stop at the same boundaries as the in-process loop.
// With no registered handlers, every executable action becomes a handoff.
/**
 * @param {{state:State|null, action:import('./contract.mjs').DeliveryAction}} snapshot
 * @param {{verify?:(state:State)=>Promise<import('./contract.mjs').DeliveryResult>,
 *   handlers?:Record<string, Handler>, completed?:string[], atLimit?:boolean, signal?:AbortSignal}} options
 * @returns {Promise<import('./contract.mjs').ExecutionOutcome | {kind:'dispatch', handler:Handler}>}
 */
export async function decideStep({ state, action }, {
  verify, handlers = {}, completed = [], atLimit = false, signal,
} = {}) {
  signal?.throwIfAborted();
  if (action.kind === 'verify-result' && verify && state) {
    const result = await verify(state);
    signal?.throwIfAborted();
    return { kind: 'complete', result, completed };
  }
  if (['request-input', 'await-approval', 'blocked'].includes(action.kind))
    return stopForAction(action, completed);
  if (atLimit) return { kind: 'limit', completed };
  if (!executable.has(action.kind) || !Object.hasOwn(handlers, action.kind))
    return stopForAction(action, completed);
  return { kind: 'dispatch', handler: handlers[action.kind] };
}

/**
 * @typedef {ReturnType<typeof import('./engine.mjs').deliveryState>} State
 * @typedef {(input:{action:import('./contract.mjs').DeliveryAction, featureId:string,
 *   task?:import('./contract.mjs').Task, signal?:AbortSignal})=>Promise<void|{cancelled:boolean}>} Handler
 * @param {{inspect:()=>Promise<{featureId?:string, state:State|null,
 *   action:import('./contract.mjs').DeliveryAction}>, handlers:Record<string, Handler>,
 *   max:number, signal?:AbortSignal,
 *   verify?:(state:State)=>Promise<import('./contract.mjs').DeliveryResult>}} options
 * @returns {Promise<import('./contract.mjs').ExecutionOutcome>}
 */
export async function dispatchDelivery({ inspect, handlers, max, signal, verify }) {
  const completed = [];
  /** @type {'inspect'|'execute'|'reconcile'} */
  let stage = 'inspect';
  let task;
  try {
    signal?.throwIfAborted();
    if (max !== Infinity && (!Number.isSafeInteger(max) || max < 1))
      throw new Error('Expected a positive action limit');
    const seen = new Set();
    let current = await inspect();
    for (let count = 0; ; count++) {
      signal?.throwIfAborted();
      const { state, action } = current;
      stage = 'reconcile';
      const decision = await decideStep(current, { verify, handlers, completed, signal, atLimit: count >= max });
      signal?.throwIfAborted();
      if (decision.kind !== 'dispatch') return decision;
      const featureId = state?.featureId ?? current.featureId;
      if (!featureId || (!state && action.kind !== 'prepare-design'))
        throw new Error('Missing feature identity');
      task = state && 'taskId' in action && action.taskId
        ? { featureId, taskId: action.taskId, designRef: state.designRef } : undefined;
      if (['implement-issue', 'checkpoint', 'resume-issue', 'recover-attempt'].includes(action.kind) && !task)
        throw new Error('Missing issue identity');
      const key = JSON.stringify([action.kind, task?.taskId, action.kind === 'prepare-design' && action.reason]);
      if (seen.has(key)) return { kind: 'interrupted', reason: 'stalled', action, completed };
      seen.add(key);
      stage = 'execute';
      const session = await decision.handler({ featureId, action: { ...action },
        task: task && { ...task }, signal });
      if (session && session.cancelled)
        return { kind: 'interrupted', reason: 'cancelled', task, completed };
      signal?.throwIfAborted();
      stage = 'reconcile';
      const next = await inspect();
      signal?.throwIfAborted();
      if (state && (!next.state || next.state.instanceId !== state.instanceId ||
          next.state.featureId !== featureId || next.state.branch !== state.branch ||
          next.state.baseline !== state.baseline ||
          (action.kind !== 'prepare-design' && next.state.designRef !== state.designRef)))
        throw new Error('Feature changed during action execution');
      if (next.state && next.state.featureId !== featureId)
        throw new Error('Unexpected feature after preparation');
      if (task) {
        const issue = next.state?.issues.find(t => t.id === task.taskId);
        if (issue?.status === 'completed' && issue.checkpoint) {
          completed.push(task.taskId);
        } else if (next.action.kind === 'request-input' || next.action.kind === 'await-approval' ||
            next.action.kind === 'blocked') {
          return stopForAction(next.action, completed);
        } else if (!('taskId' in next.action && next.action.taskId === task.taskId &&
            next.action.kind !== action.kind && executable.has(next.action.kind) &&
            Object.hasOwn(handlers, next.action.kind))) {
          return { kind: 'interrupted', reason: 'incomplete', task, action: next.action,
            status: issue?.status === 'completed' ? 'awaiting checkpoint' : issue?.status ?? 'missing', completed };
        }
      }
      current = next;
      task = undefined;
    }
  } catch (error) {
    if (signal?.aborted) return { kind: 'interrupted', reason: 'cancelled', task, completed };
    return { kind: 'failed', stage, task, completed,
      message: error instanceof Error ? error.message : String(error) };
  }
}
