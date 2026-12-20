import { executeChecks } from '../commands/checks.mjs';
import { meaningful } from './feature.mjs';
import { stopwatch } from './timings.mjs';

// Append diagnostics before the source guard, including when that guard throws.
export async function projectChecks(plan, { cwd, signal, checks, unchanged, monitor, checkTimings, rebased }) {
  const commands = plan.checks.map(({ name, command: [program, ...args] }) => ({ name, program, args }));
  let clock;
  const result = await executeChecks({ cwd, signal, commands, timeoutMs: plan.timeoutMs }, {
    before({ name }) {
      clock = stopwatch();
      monitor?.mark('check', name);
    },
    async after({ name }, output, index) {
      checkTimings?.push({ name, started_at: clock.startedAt, duration_ms: clock.elapsed() });
      const definition = plan.checks[index];
      const accepted = meaningful(definition, output);
      checks.push({ name, definition, ...output, meaningful: accepted });
      await unchanged();
      return accepted;
    },
  });
  if (result.status === 'PASSED') return null;
  const last = result.commands.at(-1);
  if (result.status === 'FAILED') return { status: 'NEEDS_DESIGN',
    message: (rebased ? 'Rebased project check failed: ' : 'Project check failed: ') + last.name };
  return { status: 'BLOCKED', message: last.problem || last.exit_code === null
    ? 'Check indeterminate: ' + (last.problem ?? last.name)
    : 'Meaningful coverage not established: ' + last.name };
}
