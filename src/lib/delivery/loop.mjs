import { measureRun, timed, countSession, countOutcome } from './metrics.mjs';
import { sessionFor } from './sessions.mjs';
import { sessionOutcome } from './outcome.mjs';
import { recoveryFor } from './recovery.mjs';
import { stopForAction } from './contract.mjs';

/**
 * The host supplies session creation. Only a persisted checkpoint advances the loop.
 * @param {{inspect:()=>Promise<{state:ReturnType<typeof import('./engine.mjs').deliveryState>|null,
 *   action:import('./contract.mjs').DeliveryAction}>,
 *   runTask:(task:import('./contract.mjs').Task, session:object)=>Promise<void|{cancelled:boolean}|import('./outcome.mjs').SessionOutcome>,
 *   max:number, signal?:AbortSignal, onMetrics?:Function}} options
 * @returns {Promise<import('./contract.mjs').ExecutionOutcome>}
 */
export function implementNext({ inspect, runTask, max, signal, onMetrics }) {
  return dispatchDelivery({ inspect, max, signal, onMetrics,
    handlers: { 'implement-issue': input => {
      const session = sessionFor(input);
      countSession(session.prompt);
      return runTask(input.task, session);
    } } });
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
    const result = await timed('stages', 'verification', () => verify(state));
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
 *   task?:import('./contract.mjs').Task, recovery?:import('./recovery.mjs').Recovery,
 *   context?:object, binding?:{branch:string, featureBaseRef:string, headRef:string, designRef:string},
 *   signal?:AbortSignal})=>Promise<void|{cancelled:boolean}|{question:string}|import('./outcome.mjs').SessionOutcome>} Handler
 * @param {{inspect:()=>Promise<{featureId?:string, context?:object, state:State|null,
 *   action:import('./contract.mjs').DeliveryAction}>, handlers:Record<string, Handler>, retryFrom?:string,
 *   max:number, signal?:AbortSignal, onMetrics?:Function, onAction?:Function,
 *   verify?:(state:State)=>Promise<import('./contract.mjs').DeliveryResult>}} options
 * @returns {Promise<import('./contract.mjs').ExecutionOutcome>}
 */
export function dispatchDelivery(options) {
  return measureRun(options.onMetrics, () => dispatch(options));
}

async function dispatch({ inspect, onAction, handlers, max, signal, verify, retryFrom }) {
  const completed = [];
  /** @type {'inspect'|'execute'|'reconcile'} */
  let stage = 'inspect';
  let task;
  try {
    signal?.throwIfAborted();
    if (max !== Infinity && (!Number.isSafeInteger(max) || max < 1))
      throw new Error('Expected a positive action limit');
    const seen = new Set();
    let current = await timed('stages', 'inspection', inspect);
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
      const recovery = recoveryFor(state, action);
      if (task && recovery?.kind === 'design')
        return { kind: 'interrupted', reason: 'design', task, recovery, completed };
      if (task && recovery?.kind === 'retry') {
        if (retryFrom !== recovery.reference)
          return { kind: 'interrupted', reason: 'retry', task, recovery, completed };
        retryFrom = undefined;
      }
      const key = JSON.stringify([action.kind, task?.taskId, action.kind === 'prepare-design' && action.reason]);
      if (seen.has(key)) return { kind: 'interrupted', reason: 'stalled', action, completed };
      seen.add(key);
      stage = 'execute';
      onAction?.(action.kind);
      const session = await timed('actions', action.kind, () => decision.handler({
        featureId, action: { ...action }, context: current.context,
        binding: state && { branch: state.branch, featureBaseRef: state.baseline,
          headRef: state.head, designRef: state.designRef },
        task: task && { ...task }, recovery, signal }));
      const outcome = sessionOutcome(session);
      countOutcome(outcome.kind);
      if (outcome.kind === 'interrupted')
        return { kind: 'interrupted', reason: 'cancelled', task, completed };
      signal?.throwIfAborted();
      stage = 'reconcile';
      const next = await timed('stages', 'reconciliation', inspect);
      signal?.throwIfAborted();
      if (state && (!next.state || next.state.instanceId !== state.instanceId ||
          next.state.featureId !== featureId || next.state.branch !== state.branch ||
          next.state.baseline !== state.baseline ||
          (action.kind !== 'prepare-design' && next.state.designRef !== state.designRef)))
        throw new Error('Feature changed during action execution');
      if (next.state && next.state.featureId !== featureId)
        throw new Error('Unexpected feature after preparation');
      const issue = task && next.state?.issues.find(t => t.id === task.taskId);
      const checkpointed = issue?.status === 'completed' && issue.checkpoint;
      if (checkpointed) completed.push(task.taskId);
      if (outcome.kind === 'needs-input')
        return stopForAction({ kind: 'request-input', question: outcome.question }, completed);
      if (outcome.kind === 'blocked' || outcome.kind === 'needs-design')
        return { kind: 'blocked', action: { kind: 'blocked', reason: outcome.reason, taskId: task?.taskId,
          cause: outcome.kind }, completed };
      if (outcome.kind === 'completed') {
        const evidence = task ? issue?.receipt : next.state?.validationEvidence;
        if (outcome.evidenceRef !== evidence)
          throw new Error('Session evidence does not match the retained result');
      }
      if (task && !checkpointed) {
        const follow = next.action;
        if (follow.kind === 'request-input' || follow.kind === 'await-approval' || follow.kind === 'blocked')
          return stopForAction(follow, completed);
        const canContinue = 'taskId' in follow && follow.taskId === task.taskId &&
          follow.kind !== action.kind && executable.has(follow.kind) && Object.hasOwn(handlers, follow.kind);
        if (!canContinue)
          return { kind: 'interrupted', reason: 'incomplete', task, action: follow,
            status: issue?.status === 'completed' ? 'awaiting checkpoint' : issue?.status ?? 'missing', completed };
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
