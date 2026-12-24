import { validateCheckpoint } from '../../tools/execution-recovery/checkpoint-recovery.mjs';

const fields = new Set(['buildCommand', 'testCommand', 'testSuccessPattern', 'defaultBranch',
  'protectedBranches', 'approval', 'maxRetries', 'maxRecoveries']);
const text = value => typeof value === 'string' && !value.includes('\0');
const nonempty = value => text(value) && value.trim();
const command = value => Array.isArray(value) && nonempty(value[0]) && value.length <= 64 &&
  value.every(arg => text(arg) && arg.length > 0 && arg.length <= 8192);
const limit = value => Number.isInteger(value) && value >= 0 && value <= 65535;

export function parseDeliveryPolicy(json) {
  if (json === undefined) return;
  try {
    return deliveryPolicy(JSON.parse(json));
  } catch {
    throw new Error('Invalid DELIVERY_POLICY. Check the delivery policy schema.');
  }
}

export function deliveryPolicy(value) {
  if (!value || Object.keys(value).some(key => !fields.has(key)) ||
      !command(value.buildCommand) || !command(value.testCommand) ||
      !nonempty(value.testSuccessPattern) || value.testSuccessPattern.length > 512 || value.approval !== 'required' ||
      !limit(value.maxRetries) || !limit(value.maxRecoveries))
    throw new Error('Invalid delivery policy');
  validateCheckpoint(value);
  return structuredClone(value);
}

// Limits narrow existing permissions. A matching receipt is still mandatory for a retry.
export function enforcePolicy(policy, handlers) {
  let remaining = policy.maxRecoveries;
  return Object.fromEntries(Object.entries(handlers).map(([kind, handle]) => [kind, input => {
    const { recovery, binding } = input;
    if (binding && [policy.defaultBranch, ...policy.protectedBranches].includes(binding.branch))
      throw new Error('Delivery policy protects this branch');
    if (recovery?.kind === 'retry' && (!recovery.consumed || recovery.consumed > policy.maxRetries))
      throw new Error('Delivery retry limit reached');
    if (['recover-validation', 'recover-attempt', 'resume-issue'].includes(kind) && remaining-- <= 0)
      throw new Error('Delivery recovery limit reached');
    return handle(input);
  }]));
}
