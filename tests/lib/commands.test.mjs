import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { executeCommands } from '../../src/lib/commands/execute.mjs';
import { executeChecks } from '../../src/lib/commands/checks.mjs';
import { executeWorkflow } from '../../src/lib/commands/workflow.mjs';
import { conductorRequest } from '../../src/lib/conductor/client.mjs';
import { projectChecks } from '../../src/lib/verification/project-checks.mjs';

const cwd = realpathSync(tmpdir());
const step = (name, script) => ({ name, program: process.execPath, args: ['-e', script] });
const plan = { cwd, timeoutMs: 5000, commands: [
  step('first', 'console.log(process.cwd(), process.env.PROBE); console.error("diagnostic")'),
  step('second', 'process.exit(7)'),
  step('third', 'console.log("unreachable")'),
] };

test('ordered subprocesses honor cwd and environment and stop at the original failure', async () => {
  const seen = [];
  const result = await executeChecks({ ...plan, env: { ...process.env, PROBE: 'a * b' } }, {
    before: step => seen.push(step.name),
    after: async step => { await Promise.resolve(); seen.push(step.name + ' guarded'); },
  });
  assert.deepEqual(seen, ['first', 'first guarded', 'second', 'second guarded']);
  assert.equal(result.status, 'FAILED');
  assert.equal(result.commands[0].stdout.trim(), cwd + ' a * b');
  assert.equal(result.commands[0].stderr.trim(), 'diagnostic');
  assert.equal(result.commands[1].exit_code, 7);
});

test('a zero exit without meaningful output stops later project checks and retains diagnostics', async () => {
  const checks = [];
  const definition = { name: 'test', command: [process.execPath, '-e', 'console.log("0 passed")'], successPattern: 'passed' };
  const failure = await projectChecks({ timeoutMs: 5000, checks: [definition, { ...definition, name: 'next' }] },
    { cwd, checks, unchanged: async () => {} });
  assert.equal(failure.status, 'BLOCKED');
  assert.equal(checks.length, 1);
  assert.equal(checks[0].definition, definition);
  assert.equal(checks[0].stdout.trim(), '0 passed');
});

test('reject cancellation before invoking either backend', async () => {
  const signal = AbortSignal.abort();
  await assert.rejects(executeChecks({ ...plan, signal }), { code: 'CANCELLED' });
  await assert.rejects(executeWorkflow(conductorRequest(cwd, cwd, plan.commands), {
    cwd, signal, invoke: () => assert.fail('started after cancellation'),
  }), { code: 'CANCELLED' });
});

test('workflow preserves the evaluator and retains malformed responses before decoding', async () => {
  const request = conductorRequest(cwd, cwd, [{ ...plan.commands[0],
    success_condition: { program: 'evaluate', args: ['with spaces'] } }]);
  const raw = { code: 2, stdout: 'broken protocol', stderr: 'diagnostic' };
  let retained;
  await assert.rejects(executeWorkflow(request, {
    cwd, timeoutMs: 4356,
    invoke: async (body, timeout) => {
      assert.deepEqual(JSON.parse(body), request);
      assert.equal(timeout, 4356);
      return raw;
    },
    onResponse: async response => { retained = response; },
  }), SyntaxError);
  assert.equal(retained, raw);
  await assert.rejects(executeChecks({ ...plan, commands: request.commands }), /external success conditions/);
});

test('adapters cannot report incomplete success, reorder commands or continue after failure', async () => {
  const rows = plan.commands.map(({ name }) => ({ name, status: 'PASSED', exit_code: 0, stdout: '', stderr: '' }));
  for (const commands of [rows.slice(0, 1), [...rows].reverse(), [{ ...rows[0], status: 'FAILED' }, ...rows.slice(1)]]) {
    await assert.rejects(executeCommands({ ...plan, timeoutScope: 'plan' }, async () => ({ status: 'PASSED', commands })),
      /Invalid command result/);
  }
});

test('check output retains UTF-8 split across pipe writes', async () => {
  const script = 'process.stdout.write(Buffer.from([0xe2])); setTimeout(() => process.stdout.write(Buffer.from([0x82,0xac])), 30)';
  const result = await executeChecks({ ...plan, commands: [step('unicode', script)] });
  assert.equal(result.commands[0].stdout, '€');
});

test('a source guard error propagates before the next check', async () => {
  const started = [];
  await assert.rejects(executeChecks(plan, {
    before: step => started.push(step.name),
    after: async () => { throw new Error('source changed'); },
  }), /source changed/);
  assert.deepEqual(started, ['first']);
});
