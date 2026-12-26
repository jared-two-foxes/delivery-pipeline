// A host can request a stop. A success claim is only a hint for reconciliation.
/**
 * @typedef {{kind:'returned'|'interrupted'} |
 *   {kind:'completed', evidenceRef:string} | {kind:'needs-input', question:string} |
 *   {kind:'blocked'|'needs-design', reason:string}} SessionOutcome
 */
const text = value => typeof value === 'string' && value.trim().length > 0;

/** @returns {SessionOutcome} */
export function sessionOutcome(value) {
  if (value === undefined) return { kind: 'returned' };
  // Compatibility with session callbacks predating structured outcomes.
  if (value && value.kind === undefined) {
    if (value.cancelled === true) return { kind: 'interrupted' };
    if (value.question !== undefined) value = { kind: 'needs-input', question: value.question };
    else if (value.cancelled === false) return { kind: 'returned' };
  }
  switch (value?.kind) {
    case 'returned':
    case 'interrupted':
      return { kind: value.kind };
    case 'completed':
      if (text(value.evidenceRef)) return { kind: value.kind, evidenceRef: value.evidenceRef };
      break;
    case 'needs-input':
      if (text(value.question)) return { kind: value.kind, question: value.question };
      break;
    case 'blocked':
    case 'needs-design':
      if (text(value.reason)) return { kind: value.kind, reason: value.reason };
  }
  throw new Error('Invalid delivery session outcome');
}
