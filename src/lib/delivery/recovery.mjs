// References are hints for the native recovery tools. Those tools authenticate
// receipts and enforce the remaining attempt budget against the live ledger.
/**
 * @typedef {{kind:'validation', attemptId:string} |
 *   {kind:'inflight'|'checkpoint'|'suspension'|'handoff'|'retry'|'design', reference:string,
 *    consumed:number}} Recovery
 * @returns {Recovery|undefined}
 */
export function recoveryFor(state, action) {
  if (action.kind === 'recover-validation') {
    if (!state?.validationAttempt) throw new Error('Missing interrupted validation identity');
    return { kind: 'validation', attemptId: state.validationAttempt };
  }
  if (!action.taskId) return;
  const issue = state?.issues.find(item => item.id === action.taskId);
  if (!issue) return;
  const retained = (kind, reference) => {
    if (!reference) throw new Error('Missing retained reference for ' + kind);
    return { kind, reference, consumed: issue.attempt ?? 0 };
  };
  if (issue.inflight) {
    if (!Number.isSafeInteger(issue.inflightAttempt) || issue.inflightAttempt < 1)
      throw new Error('Missing retained invocation attempt');
    return { ...retained('inflight', issue.inflight), consumed: issue.inflightAttempt };
  }
  if (issue.passed || action.kind === 'checkpoint') return retained('checkpoint', issue.receipt);
  if (issue.suspended) return retained('suspension', issue.suspensionRef);
  if (issue.handoff && issue.head === issue.handoff) return retained('handoff', issue.handoff);
  if (issue.attemptStatus === 'NEEDS_DESIGN') return retained('design', issue.receipt);
  if (issue.attemptStatus === 'BLOCKED') return retained('retry', issue.head ?? issue.receipt);
}

// The journal sequence and the terminal attempt count can both differ from
// the attempt consumed by the open invocation. Read its actual reservation.
export async function withInflightAttempt(state, read) {
  const issues = await Promise.all(state.issues.map(async issue => {
    if (!issue.inflight) return issue;
    const start = await read(issue.inflight);
    if (start.result?.stage !== 'STARTED' || start.featureInstanceId !== state.instanceId ||
        start.task?.featureId !== state.featureId || start.task.taskId !== issue.id ||
        start.task.designRef !== state.designRef || !Number.isSafeInteger(start.attempt) ||
        start.attempt < 1 || start.attempt < (issue.attempt ?? 0))
      throw new Error('Invalid in-flight start receipt for ' + issue.id);
    return { ...issue, inflightAttempt: start.attempt };
  }));
  return { ...state, issues };
}
