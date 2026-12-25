import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { sessionFor } from '../../src/lib/delivery/sessions.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const read = p => readFileSync(path.join(root, p), 'utf8');

test('engine dispatch selects the installed skill for each action and never assigns a human decision', () => {
  for (const [kind, skill, tool] of [
    ['prepare-design', 'init-feature', 'design-finish'],
    ['implement-issue', 'implement-task', 'prepare_issue_handoff'],
    ['resume-issue', 'implement-task', 'resume_issue'],
    ['recover-attempt', 'implement-task', 'inspect_issue_attempt'],
    ['checkpoint', 'implement-task', 'checkpoint_verified_task'],
    ['recover-validation', 'feature-delivery', 'inspect_feature_validation'],
    ['validate-feature', 'feature-delivery', 'run_feature_checks'],
  ]) {
    const session = sessionFor({ featureId: 'F', action: { kind } });
    assert.equal(session.skill, skill);
    assert.ok(session.prompt.startsWith('/skill:' + skill + ' '));
    assert.ok(session.prompt.includes(tool), kind);
    assert.ok(read(`skills/${skill}/SKILL.md`).includes(tool), skill);
  }
  for (const kind of ['request-input', 'await-approval', 'blocked', 'verify-result'])
    assert.equal(sessionFor({ featureId: 'F', action: { kind } }), undefined);
});

test('Pi workflow guidance retains implementation gates without blanket publishing bans', () => {
  for (const name of [
    'pi/delivery-prompt/delivery-rules.md',
    'skills/feature-delivery/SKILL.md',
    'skills/implement-task/SKILL.md',
  ]) {
    const text = read(name).replace(/\s+/g, ' ');
    assert.match(text, /Git\/GitHub publishing|Git and GitHub publishing/, name);
    assert.match(text, /active (?:implementation )?(?:verification\/correction loop|correction epoch)/, name);
    assert.match(text, /[Nn]ever merge PRs/, name);
    assert.match(text, /source edits/, name);
    assert.doesNotMatch(text, /do not commit or push|run build\/test commands, or commit|Feature branches may be created, committed to, pushed, rebased, and deleted freely|bash is for read-only inspection only|Bash access is for read-only discovery only/, name);
  }
});

test('the executor reference provides a usable exact-text edit', () => {
  const reference = read('skills/executor/references/operations.md');
  const example = JSON.parse(reference.match(/```json\n([\s\S]+?)\n```/)[1]);
  const [edit] = example.operations;
  assert.equal(edit.type, 'edit_file');
  assert.ok(edit.path && edit.edits.length);
  for (const { oldText, newText } of edit.edits) {
    assert.ok(oldText);
    assert.equal(typeof newText, 'string');
    assert.notEqual(oldText, newText);
  }
});

test('preparation, validation and human acceptance have separate authority', () => {
  const init = read('skills/init-feature/SKILL.md');
  const delivery = read('skills/feature-delivery/SKILL.md');
  assert.match(init, /approve_feature_direction/);
  assert.match(init, /never.{0,60}execute_and_review/is);
  assert.match(delivery, /do not call .validate_feature/i);
  assert.match(delivery, /accept_feature.{0,100}explicit.{0,20}confirmation/is);
  // The manual question skill exists and is never invoked by the delivery workflows.
  const questions = read('skills/feature-questions/SKILL.md');
  assert.match(questions, /disable-model-invocation: true/);
  assert.match(questions, /Ask, never answer/);
  for (const file of ['feature-delivery', 'implement-task', 'init-feature', 'scaffold'])
    assert.doesNotMatch(read(`skills/${file}/SKILL.md`), /Run the `feature-questions`|invoke `feature-questions`/i, file);
  assert.match(delivery, /material scope changes/);
});

test('native checkpoints, recovery and validation reuse the same durable direction authority', () => {
  const native = read('src/tools/execute-and-review/tools.mjs');
  assert.equal((native.match(/host\.confirm\(/g) ?? []).length, 0, 'approvals are given in chat, so no execute-and-review tool opens a dialog');
  assert.match(native, /approveFeatureDirection/);
  assert.doesNotMatch(native, /registerRecoveryTools|name: "(?:validate_feature|checkpoint_verified_task)"/);
  const recovery = read('src/tools/execution-recovery/tools.mjs');
  const validation = read('src/tools/feature-validation/tools.mjs');
  const checkpoint = read('src/tools/checkpoint/tools.mjs');
  assert.match(checkpoint, /name: "checkpoint_verified_task"/);
  assert.doesNotMatch(recovery, /name: "checkpoint_verified_task"/);
  assert.match(validation, /name: "validate_feature"/);
  assert.match(validation, /name: "run_feature_checks"/);
  // Suspend/resume, validate_feature and run_feature_checks ask the retained approval (no second prompt); the rewrite and foreign-commit tools read
  // Scaffold's recorded approval themselves (approved(feature)).
  assert.equal(((native + recovery + validation).match(/authorize: async \(\) =>\s*featureAuthorized/g) ?? []).length, 3);
  assert.match(read('src/tools/execute-and-review/delivery.mjs'), /requireFeatureAuthorization/);
  assert.match(read('src/tools/checkpoint/finalization.mjs'), /featureAuthorized/);
  const adapter = read('src/tools/execute-and-review/adapter.mjs');
  assert.match(adapter, /options.issueWorkflowOnly\)\s+await requireFeatureAuthorization/);
});

test('execution guides do not add a second approval after the overall direction', () => {
  for (const file of ['skills/feature-delivery/SKILL.md', 'skills/executor/SKILL.md', 'skills/implement-task/SKILL.md']) {
    const text = read(file);
    assert.doesNotMatch(text, /After \*\*separate explicit execution approval|Explicitly ask the user whether to \*\*execute/);
  }
});

test('standalone design contract is independent of delivery orchestration', () => {
  const design = read('skills/design/SKILL.md');
  const delivery = read('skills/feature-delivery/SKILL.md');
  assert.match(design, /name: design/);
  assert.match(design, /inputs, outputs|Inputs, outputs/i);
  assert.match(design, /verification strategy/);
  assert.doesNotMatch(design, /approve_feature_direction|execute_and_review|checkpoint_verified_task|validate_feature/);
  assert.match(delivery, /name: feature-delivery/);
  assert.match(read('skills/init-feature/SKILL.md'), /`design`/);
  assert.match(delivery, /`init-feature`/);
  assert.match(delivery, /execute_and_review/);
  assert.match(read('pi/delivery-prompt/delivery-rules.md'), /\/deliver/);
});

test('init-feature keeps agent-added constraints out of the ticket and shows them for approval', () => {
  const init = read('skills/init-feature/references/intake.md').replace(/\s+/g, ' ');
  assert.match(init, /do not strengthen them/);
  assert.match(init, /Agent-added constraints \(not in the ticket\)/);
  assert.match(init, /If the user has not seen it, it is not an approved constraint/);
  assert.match(init, /approve_delivery_amendment/);
});
