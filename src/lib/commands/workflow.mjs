import { decodeRunner, runConductor, DEFAULT_TIMEOUT_MS } from '../conductor/client.mjs';
import { executeCommands } from './execute.mjs';

// Keep the original serialized request and raw response available to receipt
// writers even when the runner's output cannot be decoded.
export function executeWorkflow(request, {
  cwd, signal, env, timeoutMs = DEFAULT_TIMEOUT_MS, invoke, onResponse,
}) {
  if (request.working_directory !== cwd) throw new Error('Workflow working directory mismatch');
  return executeCommands({ cwd, commands: request.commands, signal, env, timeoutMs, timeoutScope: 'plan' },
    async plan => {
      const body = JSON.stringify(request);
      const response = invoke ? await invoke(body, plan.timeoutMs) : await runConductor(body, plan);
      await onResponse?.(response);
      return decodeRunner(request, response);
    });
}
