import { isAbsolute } from 'node:path';

const validProgram = step => typeof step?.program === 'string' && step.program.length > 0 &&
  Array.isArray(step.args) && step.args.every(arg => typeof arg === 'string');
const statuses = new Set(['PASSED', 'FAILED', 'BLOCKED']);

/**
 * Execute one ordered plan exactly once. Commands are {name, program, args,
 * success_condition?}. env replaces the inherited environment when supplied.
 * The deadline covers a command or the whole plan as specified by timeoutScope.
 * Adapters return {status, commands} with the executed prefix in order.
 * A protocol/transport exception carries no authority to retry a partial plan.
 */
export async function executeCommands({ cwd, commands, signal, timeoutMs, timeoutScope, env = process.env }, adapter) {
  if (!isAbsolute(cwd) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 ||
      !['command', 'plan'].includes(timeoutScope) || !Array.isArray(commands) || !commands.length ||
      !commands.every(step => validProgram(step) && typeof step.name === 'string' && step.name &&
        (step.success_condition === undefined || validProgram(step.success_condition)))) {
    throw new Error('Invalid command plan');
  }
  if (signal?.aborted) throw Object.assign(new Error('CANCELLED: command plan interrupted'), { code: 'CANCELLED' });
  const result = await adapter({ cwd, commands, signal, timeoutMs, timeoutScope, env });
  const rows = result?.commands;
  if (!statuses.has(result?.status) || !Array.isArray(rows) || rows.length > commands.length ||
      (result.status === 'PASSED' && rows.length !== commands.length) ||
      (!rows.length && result.status !== 'BLOCKED') ||
      !rows.every((row, index) => row.name === commands[index].name &&
        row.status === (index === rows.length - 1 ? result.status : 'PASSED') &&
        (Number.isInteger(row.exit_code) || row.exit_code === null) &&
        (row.status !== 'PASSED' || commands[index].success_condition || row.exit_code === 0) &&
        typeof row.stdout === 'string' && typeof row.stderr === 'string')) {
    throw new Error('Invalid command result or execution order');
  }
  return result;
}
