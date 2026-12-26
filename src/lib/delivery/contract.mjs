// Actions describe proposed work. Only verifyDelivery can produce a publishable result.
/**
 * @typedef {{featureId:string, taskId:string, designRef:string}} Task
 * @typedef {{kind:'request-input', question:string} | {kind:'await-approval'}} HumanAction
 * @typedef {{kind:'blocked', reason:string, taskId?:string, cause?:'blocked'|'needs-design'}} BlockedAction
 * @typedef {{kind:'prepare-design', reason:'missing-feature'|'unfinished-design'} |
 *   {kind:'implement-issue'|'checkpoint'|'resume-issue'|'recover-attempt', taskId:string} |
 *   {kind:'recover-validation'|'validate-feature'|'verify-result'|'accepted'}} DeliveryActionWithoutStops
 * @typedef {DeliveryActionWithoutStops | HumanAction | BlockedAction} DeliveryAction
 * @typedef {{schema:'delivery.result/v1', ticket:string, branch:string, baseline:string,
 *   head:string, status:'checked'|'verified', evidence:string,
 *   checks:Array<{name:string, exitCode:number}>}} DeliveryResult
 * @typedef {DeliveryAction | {kind:'complete', result:DeliveryResult}} ProgressAction
 * @typedef {{completed:string[]} & (
 *   {kind:'interrupted', reason:'retry'|'design', task:Task, recovery:import('./recovery.mjs').Recovery} |
 *   {kind:'limit'} |
 *   {kind:'complete', result:DeliveryResult} |
 *   {kind:'interrupted', reason:'stalled', action:DeliveryAction} |
 *   {kind:'handoff', action:DeliveryActionWithoutStops} |
 *   {kind:'blocked', action:BlockedAction} |
 *   {kind:'interrupted', reason:'human', action:HumanAction} |
 *   {kind:'interrupted', reason:'cancelled', task?:Task} |
 *   {kind:'interrupted', reason:'incomplete', task:Task, status:string, action:DeliveryAction} |
 *   {kind:'failed', stage:'inspect'|'execute'|'reconcile', message:string, task?:Task}
 * )} ExecutionOutcome
 */

/** @param {DeliveryAction} action @param {string[]} completed @returns {ExecutionOutcome} */
export function stopForAction(action, completed) {
  switch (action.kind) {
    case 'request-input':
    case 'await-approval':
      return { kind: 'interrupted', reason: 'human', action, completed };
    case 'blocked':
      return { kind: 'blocked', action, completed };
    default:
      return { kind: 'handoff', action, completed };
  }
}
