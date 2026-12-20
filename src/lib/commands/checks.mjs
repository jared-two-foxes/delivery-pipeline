import { runCheck } from './check-process.mjs';
import { executeCommands } from './execute.mjs';

// A guard can reject a zero exit (for example, insufficient test output).
// Await it before starting another command so snapshot checks stay ordered.
export function executeChecks(plan, { before, after } = {}) {
  return executeCommands({ ...plan, timeoutScope: 'command' }, async execution => {
    if (execution.commands.some(step => step.success_condition))
      throw new Error('Check subprocesses cannot run external success conditions');
    const commands = [];
    for (const [index, step] of execution.commands.entries()) {
      before?.(step);
      const output = await runCheck([step.program, ...step.args], execution);
      const accepted = await after?.(step, output, index);
      const status = output.problem || output.exit_code === null ? 'BLOCKED'
        : output.exit_code !== 0 ? 'FAILED' : accepted === false ? 'BLOCKED' : 'PASSED';
      commands.push({ name: step.name, status, ...output });
      if (status !== 'PASSED') return { status, commands };
    }
    return { status: 'PASSED', commands };
  });
}
