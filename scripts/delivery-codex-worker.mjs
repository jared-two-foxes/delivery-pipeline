#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { approved } from '../src/lib/authorization/feature.mjs';

const run = promisify(execFile);
const [featureId] = process.argv.slice(2);

async function readFeature() {
  const { stdout } = await run('scaffold', ['list', '--feature', featureId]);
  const feature = JSON.parse(stdout).feature;
  if (feature?.id !== featureId || !feature.workflow?.instance_id) {
    throw new Error('No existing Scaffold feature instance for this job');
  }
  return feature;
}

async function git(...args) {
  const { stdout } = await run('git', args);
  return stdout.trim();
}

async function validated(feature) {
  const validation = feature.validation;
  if (!['checked', 'verified', 'accepted'].includes(validation?.status)) return false;
  const result = validation.history?.findLast(entry =>
    entry.event === 'finished' && entry.attempt_id === validation.current)?.result;
  return result?.status === 'PASSED' &&
    result.binding?.task_revision === feature.task_revision &&
    result.binding?.head === feature.head &&
    result.binding?.head === await git('rev-parse', 'HEAD') &&
    await git('status', '--porcelain=v1') === '';
}

try {
  if (!featureId || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(featureId)) {
    throw new Error('Expected a Scaffold feature ID');
  }
  const before = await readFeature();
  if (await git('symbolic-ref', '--short', 'HEAD') !== before.branch) {
    throw new Error('Checkout must be on the existing Scaffold feature branch');
  }
  if (!(await validated(before))) {
    if (before.workflow.phase !== 'implement' || !approved(before)) {
      throw new Error('The existing Scaffold feature needs a completed design and recorded direction approval');
    }
    const prompt = [
      `Use the feature-delivery skill to implement the existing prepared Scaffold feature ${featureId}.`,
      `The expected Scaffold instance is ${JSON.stringify(before.workflow.instance_id)}.`,
      'Confirm the existing direction approval and completed design before applying source changes.',
      'Stop and report any missing approval, changed instance, unfinished design, or material scope change.',
      'Use the Delivery MCP tools for execution, independent review, checkpoints, and final feature checks.',
      'Keep all changes and checkpoints local. Do not push, open a pull request, accept the feature, or merge.',
    ].join('\n');
    const worker = spawn('codex', [
      '--ask-for-approval', 'never', 'exec', '--sandbox', 'workspace-write', prompt,
    ], { stdio: 'inherit' });
    const [code, signal] = await once(worker, 'close');
    if (code !== 0) throw new Error(`Codex stopped: ${signal ?? code}`);
    const after = await readFeature();
    if (after.workflow.instance_id !== before.workflow.instance_id ||
        after.branch !== before.branch ||
        await git('symbolic-ref', '--short', 'HEAD') !== before.branch ||
        !(await validated(after))) {
      throw new Error('No current Scaffold validation for the clean checkout on the original feature instance and branch');
    }
  }
  console.log(`Scaffold feature ${featureId} has current validation at ${await git('rev-parse', 'HEAD')}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
