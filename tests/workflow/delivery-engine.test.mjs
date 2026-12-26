import { verifyWorkspace } from '../../src/lib/delivery/workspace.mjs';
import { snapshot } from '../../src/lib/git/snapshot.mjs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { approveGraph } from '../helpers/issue-plan.mjs';
import { approveFeatureDirection } from '../../src/tools/scaffold/feature-authorization.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deliveryState, nextAction } from '../../src/lib/delivery/engine.mjs';
import { enforcePolicy } from '../../src/lib/delivery/policy.mjs';
import { parseDeliveryPolicy, deliveryProgress, inspectDelivery, runDelivery, runDeliverySessions, runImplementation, lastCheckpoint, verifyDelivery, workerStep } from '../../src/delivery.mjs';
import { createMcpCaller } from '../../src/lib/host/mcp.mjs';
import { createValidator, deliveryTools } from '../../src/registry.mjs';
import { conductorFixture } from '../helpers/conductor-executables.mjs';
import { fixture, integration } from '../helpers/feature-fixture.mjs';

const policy = {
  approval: 'required', maxRetries: 1, maxRecoveries: 2, defaultBranch: 'main', protectedBranches: [],
  buildCommand: ['build'], testCommand: ['test'], testSuccessPattern: '12 tests passed',
};

test('policy fails closed and bounds recovery and receipt-based retries', () => {
  assert.equal(parseDeliveryPolicy(undefined), undefined);
  assert.deepEqual(parseDeliveryPolicy(JSON.stringify(policy)), policy);
  for (const patch of [{ approval: 'skip' }, { buildCommand: [] }, { testCommand: [''] },
    { testSuccessPattern: ' ' }, { maxRetries: -1 }, { maxRecoveries: 65536 }, { unknown: true }])
    assert.throws(() => parseDeliveryPolicy(JSON.stringify({ ...policy, ...patch })), /Invalid DELIVERY_POLICY/);
  const resume = enforcePolicy(policy, { 'resume-issue': () => true })['resume-issue'];
  assert.throws(() => resume({ binding: { branch: 'main' } }), /protects/);
  assert.throws(() => resume({ recovery: { kind: 'retry', consumed: 2 } }), /retry limit/);
  assert.equal(resume({ recovery: { kind: 'retry', consumed: 1 } }), true);
  assert.equal(resume({}), true);
  assert.throws(() => resume({}), /recovery limit/);
});

const feature = {
  id: 'F', workflow: { phase: 'implement', instance_id: 'one' },
  direction_scope: 'scope', direction: { scope_digest: 'scope' },
  head: 'h', base: 'b', branch: 'topic', task_revision: 1, design_ref: 'd',
};
const decide = (task, patch = {}, selected = null) => nextAction(deliveryState({
  ...feature, tasks: { T: { id: 'T', ...task } }, ...patch,
}, selected));

test('preparation, operator questions and approval precede issue execution', () => {
  assert.equal(nextAction(null).kind, 'prepare-design');
  assert.equal(nextAction(null, { question: 'which?' }).kind, 'request-input');
  assert.equal(decide({}, { workflow: { phase: 'design' } }).kind, 'prepare-design');
  assert.equal(decide({}, { direction: null }).kind, 'await-approval');
  assert.equal(decide({ status: 'pending' }).kind, 'blocked');
  assert.equal(decide({ status: 'pending' }, {}, 'T').kind, 'implement-issue');
});

test('classify interrupted work without retrying, skipping or inferring completion', () => {
  const active = { status: 'in_progress' };
  assert.equal(decide(active).kind, 'resume-issue');
  assert.equal(decide({ ...active, delivery: { inflight: 'receipt' } }).kind, 'recover-attempt');
  assert.equal(decide({ ...active, attempts: [{ status: 'PASSED' }] }).kind, 'recover-attempt');
  assert.equal(decide({ status: 'completed' }).kind, 'checkpoint');
  assert.equal(decide({ status: 'pending', suspension: { reference: 'r' } }).kind, 'resume-issue');
  assert.equal(decide({ status: 'failed' }).reason, 'failed');
  const done = { status: 'completed', checkpoint: { commit: 'h' } };
  assert.equal(decide(done).kind, 'validate-feature');
  assert.equal(decide(done, { validation: { status: 'validating' } }).kind, 'recover-validation');
  const binding = { feature_id: 'F', head: 'h', baseline: 'b', branch: 'topic', task_revision: 1, design_ref: 'd' };
  const validation = { status: 'checked', current: 'v', history: [
    { event: 'finished', attempt_id: 'v', result: { status: 'PASSED', binding } },
  ] };
  assert.equal(decide(done, { validation }).kind, 'verify-result');
  assert.equal(decide(done, { validation: { ...validation, status: 'accepted' } }).kind, 'accepted');
  assert.equal(decide(done, { validation: { status: 'failed' } }).reason, 'validation-failed');
  assert.equal(decide(done, { validation, task_revision: 2 }).kind, 'validate-feature');
});

test('implementation metrics report pre-aborted runs once without discovery', async () => {
  const reports = [];
  await runImplementation('.', { signal: AbortSignal.abort(), runTask: assert.fail,
    onMetrics: report => reports.push(report) });
  assert.equal(reports.length, 1);
  assert.equal(reports[0].result, 'interrupted');
  assert.equal(reports[0].sessions, 0);
  assert.equal(reports[0].processes.git, 0);
  assert.equal(reports[0].processes.scaffold, 0);
});

test('implementation metrics include automatic feature discovery exactly once', integration, async t => {
  const f = await fixture(t);
  await f.add('one', [], 'F5');
  await approveGraph(f.call);
  const reports = [];
  for (const featureId of ['F5', undefined]) {
    const result = await runImplementation(f.dir, { featureId, runTask: assert.fail,
      onMetrics: report => reports.push(report) });
    assert.equal(result.reason, 'human');
  }
  assert.equal(reports.length, 2);
  const [explicit, automatic] = reports;
  assert.ok(automatic.processes.git > explicit.processes.git);
  assert.ok(automatic.processes.scaffold > explicit.processes.scaffold);
});

test('one real feature progresses from selection through authenticated result and revision', integration, async t => {
  const f = await fixture(t);
  const scope = { ticket: 'F5', branch: 'feature/test', baseline: f.base };
  await f.add('one', [], 'F5');
  assert.equal((await workerStep(f.dir, scope)).stage, 'prepare');
  await approveGraph(f.call);
  assert.equal((await inspectDelivery(f.dir, 'F5')).action.kind, 'await-approval');
  const paused = await runImplementation(f.dir, { featureId: 'F5', runTask: assert.fail });
  assert.equal(paused.reason, 'human');
  assert.equal((await workerStep(f.dir, scope)).stage, 'prepare');
  const approval = await approveFeatureDirection({ featureId: 'F5' }, { directory: f.dir }, { confirm: async () => true });
  assert.ok(approval.ok);
  await f.prepare();
  const inspect = () => inspectDelivery(f.dir, 'F5');
  const first = await inspect();
  assert.equal(first.action.kind, 'implement-issue');
  assert.equal(first.action.taskId, 'one');
  const cli = fileURLToPath(new URL('../../cli/delivery', import.meta.url));
  const wire = JSON.parse(execFileSync(process.execPath, [cli, 'call', 'delivery_next', '--stdin'],
    { cwd: f.dir, input: JSON.stringify({ featureId: 'F5' }) }));
  assert.deepEqual(wire.details.action, first.action);
  const readOnly = await deliveryProgress(f.dir, 'F5', { handlers: { 'implement-issue': assert.fail } });
  assert.deepEqual(readOnly.action, first.action);
  const call = createMcpCaller(deliveryTools(), { cwd: f.dir, validate: createValidator() });
  const mcp = await call('delivery_next', { featureId: 'F5' });
  assert.deepEqual(JSON.parse(mcp.content[0].text), wire.details);
  const request = { featureId: 'F5', includeSession: true };
  const cliPlan = JSON.parse(execFileSync(process.execPath, [cli, 'call', 'delivery_next', '--stdin'],
    { cwd: f.dir, input: JSON.stringify(request) })).details;
  const mcpPlan = JSON.parse((await call('delivery_next', request)).content[0].text);
  assert.deepEqual(cliPlan, mcpPlan);
  assert.equal(cliPlan.session.task.taskId, 'one');
  assert.equal(cliPlan.session.skill, 'implement-task');
  const context = cliPlan.session.context;
  assert.equal(context.schema, 'delivery.context/v1');
  assert.equal(context.instanceId, first.state.instanceId);
  assert.equal(context.scope.issue.id, 'one');
  assert.ok(context.scope.issue.design.verification);
  assert.ok(context.scope.requirements.length);
  assert.ok(!('tasks' in context.scope));
  assert.equal(wire.details.session, undefined);
  const mismatch = await runDeliverySessions(f.dir, 'F5', {
    scope: { ...scope, branch: 'other' }, startSession: assert.fail,
  });
  assert.match(mismatch.message, /worker scope/);
  assert.equal((await workerStep(f.dir, scope)).stage, 'execute');
  await assert.rejects(workerStep(f.dir, { ...scope, baseline: '0'.repeat(40) }), /different branch or baseline/);
  const pi = await runImplementation(f.dir, {
    runTask: async (task, session) => {
      assert.deepEqual(session.context, context);
      assert.equal(task.taskId, first.action.taskId);
      await f.finish(task.taskId);
    },
  });
  assert.deepEqual(pi, { kind: 'limit', completed: ['one'] });
  await f.prepare();
  assert.equal((await inspect()).action.kind, 'validate-feature');
  const beforeChecks = (await inspect()).state;
  const checked = await f.checks();
  assert.equal(checked.status, 'PASSED', JSON.stringify(checked));
  await assert.rejects(verifyDelivery(f.dir, scope, beforeChecks), /changed before verification/);
  assert.equal((await workerStep(f.dir, scope)).stage, 'verify');
  assert.equal((await workerStep(f.dir, scope, { revision: true })).stage, 'execute');
  const tool = deliveryTools().find(tool => tool.name === 'delivery_next');
  const progress = await tool.execute({ featureId: 'F5' }, { cwd: f.dir });
  assert.equal(progress.details.action?.kind, 'complete', JSON.stringify(progress.details));
  assert.equal(progress.details.action.result.evidence, checked.evidenceRef);
  const handoff = await runImplementation(f.dir, { featureId: 'F5', runTask: assert.fail });
  assert.equal(handoff.action.kind, 'verify-result');
  const completed = await call('delivery_next', { featureId: 'F5' });
  assert.deepEqual(JSON.parse(completed.content[0].text), progress.details);
  await assert.rejects(verifyDelivery(f.dir, { ...scope, branch: 'other' }), /current passing/);
  f.g('commit', '--allow-empty', '-qm', 'unvalidated change');
  await assert.rejects(verifyDelivery(f.dir, scope), /current passing/);
  assert.equal((await workerStep(f.dir, scope)).stage, 'execute');
});

test('checkpoint diagnostics survive an interrupted second checkpoint', integration, async t => {
  const f = await fixture(t);
  await f.add('parent');
  await f.add('one', [], 'parent');
  await f.finish('one');
  const first = f.g('rev-parse', 'HEAD');
  await f.finish('parent', true, { checkpoint: false });
  assert.equal(await lastCheckpoint(f.dir, {
    ticket: 'F5', branch: 'feature/test', baseline: f.base,
  }), first);
  const paused = await runDelivery(f.dir, 'F5', { handlers: {
    checkpoint: async ({ recovery, task }) => {
      assert.equal(task.taskId, 'parent');
      assert.equal(recovery.kind, 'checkpoint');
      assert.equal(recovery.reference, (await f.call('list')).feature.tasks.parent.attempts.at(-1).receipt);
      return { question: 'Confirm checkpoint?' };
    },
  } });
  assert.equal(paused.reason, 'human', JSON.stringify(paused));
  const pending = await runDelivery(f.dir, 'F5', {
    question: paused.action.question, handlers: { checkpoint: assert.fail },
  });
  assert.deepEqual(pending, paused);
  assert.equal((await inspectDelivery(f.dir, 'F5')).action.kind, 'checkpoint');
  const conductor = join(f.dir, '..', 'conductor.mjs');
  await writeFile(conductor, '#!/usr/bin/env node\n' + conductorFixture, { mode: 0o755 });
  const previous = process.env.CONDUCTOR_BIN;
  t.after(() => {
    if (previous === undefined) delete process.env.CONDUCTOR_BIN;
    else process.env.CONDUCTOR_BIN = previous;
  });
  process.env.CONDUCTOR_BIN = conductor;
  const result = await runDeliverySessions(f.dir, 'F5', { policy, max: 1, startSession: assert.fail });
  assert.deepEqual(result.completed, ['parent'], JSON.stringify(result));
});

test('verification rejects late branch, worktree and index changes', integration, async t => {
  const f = await fixture(t);
  const before = await snapshot(f.dir);
  const verify = change => verifyWorkspace(f.dir, 'feature/test', before.head, async () => {
    await change();
    return { before, result: 'complete' };
  });
  assert.equal(await verify(() => {}), 'complete');
  await assert.rejects(verify(() => f.g('checkout', '-qb', 'other')), /changed during verification/);
  f.g('checkout', '-q', 'feature/test');
  await assert.rejects(verify(() => writeFile(join(f.dir, 'late.txt'), 'edit')), /changed during verification/);
  await assert.rejects(verify(() => f.g('add', 'late.txt')), /changed during verification/);
});

test('runDelivery follows persisted actions through authenticated completion', integration, async t => {
  const f = await fixture(t);
  const calls = [];
  const result = await runDelivery(f.dir, 'F5', { max: 4, handlers: {
    'prepare-design': async () => {
      calls.push('prepare');
      await f.add('one', [], 'F5');
      await approveGraph(f.call);
      await approveFeatureDirection({ featureId: 'F5' }, { directory: f.dir }, { confirm: async () => true });
    },
    'implement-issue': async ({ task }) => {
      calls.push(task.taskId);
      await f.finish(task.taskId, task.taskId === 'F5');
    },
    'validate-feature': async () => {
      calls.push('checks');
      await f.checks();
    },
    'verify-result': assert.fail,
  } });
  assert.equal(result.kind, 'complete', JSON.stringify(result));
  assert.equal(result.result.head, f.g('rev-parse', 'HEAD'));
  assert.deepEqual(calls, ['prepare', 'one', 'F5', 'checks']);
  assert.deepEqual(result.completed, ['one', 'F5']);
});

test('Pi cancellation precedes discovery and explicit feature inspection', async () => {
  for (const featureId of [undefined, 'F5']) {
    const result = await runImplementation('/missing-checkout', {
      featureId, signal: AbortSignal.abort(), runTask: assert.fail,
    });
    assert.deepEqual(result, { kind: 'interrupted', reason: 'cancelled', completed: [] });
  }
});

test('validation recovery receives trusted checks before any receipt is retained', integration, async t => {
  const f = await fixture(t);
  await f.add('one');
  await f.finish('one');
  const sessions = [];
  const { buildCommand, testCommand, testSuccessPattern } = policy;
  const checks = { buildCommand, testCommand, testSuccessPattern };
  const result = await f.checks(checks, {
    interrupt: async stage => {
      if (stage !== 'beforeChecks') return;
      for (const options of [{ policy }, { checks }, {}]) {
        await runDeliverySessions(f.dir, 'F5', {
          ...options,
          startSession: async session => {
            sessions.push(session);
            return { cancelled: true };
          },
        });
      }
      throw new Error('Stop before retaining validation evidence');
    },
  });
  assert.equal(result.status, 'BLOCKED');
  assert.equal(sessions.length, 3);
  const [trusted, embedded, fallback] = sessions;
  assert.equal(trusted.action.kind, 'recover-validation');
  assert.equal(trusted.recovery.kind, 'validation');
  assert.match(trusted.prompt, /inspect_feature_validation/);
  const plan = JSON.stringify(checks);
  assert.ok(embedded.prompt.includes(plan));
  assert.ok(trusted.prompt.includes(plan));
  assert.ok(!fallback.prompt.includes(plan));
});

test('production sessions reach native checks and authenticated completion', integration, async t => {
  const f = await fixture(t);
  const { buildCommand, testCommand, testSuccessPattern } = f.args();
  const calls = [];
  let metrics;
  const outcome = await runDeliverySessions(f.dir, 'F5', {
    onMetrics: value => { metrics = value; },
    policy: { ...policy, buildCommand, testCommand, testSuccessPattern },
    startSession: async ({ skill, task, prompt }) => {
      assert.ok(prompt.startsWith('/skill:' + skill + ' '));
      calls.push(task?.taskId ?? skill);
      if (skill === 'init-feature') {
        await f.add('one', [], 'F5');
        await approveGraph(f.call);
        await approveFeatureDirection({ featureId: 'F5' }, { directory: f.dir }, { confirm: async () => true });
      } else {
        assert.equal(skill, 'implement-task');
        assert.match(prompt, /checkpoint policy/);
        await f.finish(task.taskId, task.taskId === 'F5');
      }
    },
  });
  assert.equal(outcome.kind, 'complete', JSON.stringify(outcome));
  assert.equal(outcome.result.status, 'checked');
  assert.equal(outcome.result.head, f.g('rev-parse', 'HEAD'));
  assert.deepEqual(calls, ['init-feature', 'one', 'F5']);
  assert.equal(metrics.sessions, 3);
  assert.equal(metrics.actions['implement-issue'].count, 2);
  assert.equal(metrics.actions['validate-feature'].count, 1);
  assert.equal(metrics.checkpoints, 2);
  assert.equal(metrics.stages.verification.count, 1);
  assert.ok(metrics.processes.scaffold > 0 && metrics.processes.git > 0 && metrics.processes.check >= 2);
  assert.ok(metrics.promptBytes > 0);
  assert.doesNotMatch(JSON.stringify(metrics), /F5|testSuccessPattern|integration tests passed/);
  const stale = await runDeliverySessions(f.dir, 'F5', { policy, startSession: assert.fail });
  assert.equal(stale.kind, 'failed');
  assert.match(stale.message, /Retained checks differ/);
});

test('Pi reads operator policy before starting a session', integration, async t => {
  const f = await fixture(t);
  const { default: extension } = await import('../../pi/implement-next/index.ts');
  const commands = new Map();
  extension({ registerCommand: (name, command) => commands.set(name, command) });
  const previous = process.env.DELIVERY_POLICY;
  t.after(() => {
    if (previous === undefined) delete process.env.DELIVERY_POLICY;
    else process.env.DELIVERY_POLICY = previous;
  });
  process.env.DELIVERY_POLICY = JSON.stringify({ ...policy, protectedBranches: ['feature/test'] });
  const messages = [];
  await commands.get('deliver').handler('F5', {
    cwd: f.dir, ui: { notify: message => messages.push(message) }, newSession: assert.fail,
  });
  assert.match(messages.join(' '), /protects this branch/);
});

test('Pi deliver uses replacement sessions and stops at a human boundary', integration, async t => {
  const f = await fixture(t);
  const { default: extension } = await import('../../pi/implement-next/index.ts');
  const commands = new Map();
  extension({ registerCommand: (name, command) => commands.set(name, command) });
  const notifications = [], prompts = [];
  const child = {
    ui: { notify: (...args) => notifications.push(args) },
    sendUserMessage: async prompt => {
      prompts.push(prompt);
      await f.add('one', [], 'F5');
      await approveGraph(f.call);
    },
    waitForIdle: async () => {},
  };
  await commands.get('deliver').handler('F5', {
    cwd: f.dir, ui: { notify: assert.fail },
    newSession: async ({ withSession }) => {
      await withSession(child);
      return { cancelled: false };
    },
  });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /^\/skill:init-feature /);
  assert.deepEqual(notifications, [['Waiting for design approval.', 'warning']]);
});
