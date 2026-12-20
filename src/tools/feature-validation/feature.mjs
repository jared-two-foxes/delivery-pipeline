import { requireFeaturePass, requireRecordedPass, TASK_ISSUER } from '../../lib/verification/recorded-pass.mjs';
// Verification-only final feature gate. Pi retains selection, design and correction decisions.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { git, assertNoGitOperation } from '../../lib/git/tree.mjs';
import { featureTimings, stopwatch } from '../../lib/verification/timings.mjs';
import {
  createPreconditionCache,
  memoizePreconditions,
  preconditionCacheStats,
} from '../../lib/verification/precondition-cache.mjs';
import { authenticateTaskEvidence } from '../../lib/verification/task-evidence.mjs';
import { reviewEvidence } from '../../lib/verification/review-evidence.mjs';
import {
  digest,
  retainFeatureEvidence,
  readFeatureEvidence,
} from '../../lib/evidence/store.mjs';
import { snapshot } from '../../lib/git/snapshot.mjs';
import { foreignHistoryRequirements, verifyHistory } from '../../lib/verification/history.mjs';
import { ledgerCheckpoints } from '../../lib/verification/checkpoints.mjs';
import { scaffoldTasks, invoke, checkStatePaths } from '../scaffold/adapter.mjs';
import { scaffoldCommand } from '../../lib/scaffold/contracts.mjs';
import { reviewChanges } from '../../lib/review/adapter.mjs';
import {
  planFor,
  meaningful,
  approvedDesign,
  featureRequirements,
  reviewScope,
  authenticateFeatureRecord,
  featureObligationsVerified,
  obligationsToAssess,
} from '../../lib/verification/feature.mjs';
import { monitorTrackedInputs } from '../../lib/git/monitor.mjs';
import { runCheck } from './check-process.mjs';
import { obligationsVerified, findingObligations } from '../../lib/verification/obligations.mjs';
import { authenticateAmendment } from '../../lib/authorization/amendment.mjs';
import {
  requirementObligationId,
  unverifiedRequirements,
  describeUnverifiedRequirements,
} from '../../lib/verification/requirements.mjs';

const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
const result = (status, fields = {}) => ({ schema: 'pi.feature-validation/v1', status, ...fields });
// A failure whose message starts with a known code carries it as `reason`, so failure reporting names the remedy.
const codeOf = (error) => /^(REQUIREMENT_[A-Z_]+):/.exec(error.message) ? { reason: /^(REQUIREMENT_[A-Z_]+):/.exec(error.message)[1] } : {};
const stable = (a, b) => a.head === b.head && a.tree === b.tree && a.digest === b.digest && b.clean && !b.bookkeepingVisible;

async function state(repository, featureId, options) {
  const response = await scaffoldTasks({ operation: 'list', feature_id: featureId }, { directory: repository }, options.scaffoldOptions);
  requireValue(response.ok, 'Cannot inspect Scaffold: ' + (response.message ?? 'invalid response'));
  return response.data.feature;
}
export async function lifecycle(repository, operation, featureId, payload, options) {
  await checkStatePaths(repository);
  // Final-validation bookkeeping is an internal, bounded operation; do not
  // expose it via the native scaffold_tasks allowlist. Scaffold groups these
  // under `scaffold internal`.
  requireValue(['validation-start', 'validation-record', 'validation-invalidate', 'validation-accept'].includes(operation),
    'Unsupported internal Scaffold validation transition');
  const response = await (options.scaffoldOptions?.invokeScaffold ?? invoke)('scaffold',
    [...scaffoldCommand(operation), '--feature=' + featureId, '--input', '-'],
    { cwd: repository, input: JSON.stringify(payload) });
  requireValue(response.code === 0, 'Scaffold validation transition failed: ' + response.stderr?.slice(0, 4000));
  const data = JSON.parse(response.stdout);
  requireValue(data.schema_version === 3 && data.feature?.id === featureId && data.feature.validation,
    'Unsupported Scaffold validation response; Scaffold ledger schema 3 required');
  return data.feature;
}

// `memo` ({cache, fresh}) is optional: without it every call derives everything.
export async function featurePreconditions(repository, args, options = {}, memo) {
  await assertNoGitOperation(repository);
  requireValue(git(repository, ['symbolic-ref', '--quiet', '--short', 'HEAD']) === args.branch, 'Feature branch changed or detached');
  const before = await snapshot(repository);
  requireValue(before.clean && !before.bookkeepingVisible && before.head === args.headRef &&
    before.tree === git(repository, ['rev-parse', args.headRef + '^{tree}']), 'Validation requires clean matching HEAD/index/worktree and ignored Scaffold');
  const feature = await state(repository, args.featureId, options);
  requireValue(feature.design_ref === args.designRef, 'Approved design identity mismatch');
  const design = approvedDesign(repository, feature);
  requireValue(feature.base === args.featureBaseRef, 'History base mismatch: the ledger records ' + feature.base + ' (the fork point, or the commit the branch was last rebased onto)');
  requireValue(feature.workflow.phase === 'implement', 'Finish issue graph design before feature validation');
  // Every canonical requirement must have applicable evidence for every contributor and verifier before any
  // project check runs. Scaffold refuses validation-start otherwise; this names exactly what is outstanding.
  const traceability = await requirementTraceability(repository, args.featureId, options);
  // The authentication below is a pure function of the feature (minus the validation
  // state only this gate writes), these arguments, immutable Git objects and the
  // evidence files, so it can be reused while all of those are unchanged.
  const { validation: _validation, ...featureWithoutValidation } = feature;
  const derived = await memoizePreconditions(memo?.cache, repository, [
    repository, featureWithoutValidation, args.featureId, args.designRef, args.headRef,
    args.featureBaseRef, args.branch, args.resumeEvidenceRef ?? null,
  ], async () => {
  const tasks = feature.tasks;
  for (const task of Object.values(tasks)) for (const a of task.delivery?.context?.amendments ?? [])
    requireValue(equal(await authenticateAmendment(repository, a.reference,
      { featureId: feature.id, taskId: task.id, designRef: feature.design_ref }), a), 'Invalid persisted feature amendment');
  const identifiers = Object.keys(tasks);
  requireValue(identifiers.length > 0 && identifiers.every(id => tasks[id].status === 'completed'),
    'All required tasks, including recursive parents, must be completed');
  // Git must match the history the ledger recorded, and every completed task must have its checkpoint.
  verifyHistory(repository, feature, { head: args.headRef });
  const checkpoints = ledgerCheckpoints(feature);
  // Preserve the Scaffold journal as recorded. Only close a historical check in
  // the review view when the authenticated checkpoint assessed its passing retry.
  const reviewTasks = structuredClone(tasks);
  for (const checkpoint of checkpoints) {
    const task = reviewTasks[checkpoint.taskId];
    const binding = { featureId: feature.id, taskId: task.id, designRef: feature.design_ref };
    const receipt = await authenticateTaskEvidence(repository, checkpoint.evidenceRef, binding);
    requireRecordedPass(feature, binding, checkpoint.evidenceRef, receipt);
    if (!task.delivery?.context?.obligations?.some(o => o.id.startsWith('check-') && o.status === 'open')) continue;
    if (receipt.producer !== 'pi.command-receipts/v2') continue;
    const { runner, review } = receipt.result.conductor;
    const resolved = new Set(reviewEvidence(receipt, runner, receipt.reviewSnapshot).checks
      .flatMap(check => check.resolvesCheckObligations));
    for (const obligation of task.delivery.context.obligations)
      if (resolved.has(obligation.id) && review.obligation_assessments?.some(a =>
        a.obligation_id === obligation.id && a.disposition === 'verified'))
        obligation.status = 'independently_verified';
  }
  const reviews = [];
  const resumedId = args.resumeEvidenceRef ? (await readFeatureEvidence(repository, args.resumeEvidenceRef)).attemptId : null;
  // Prior reviews are the feature's recorded validation results (Scaffold keeps their references).
  for (const h of feature.validation?.history ?? []) {
    if (h.event !== 'finished') continue;
    const r = await readFeatureEvidence(repository, h.result.reference, { featureId: args.featureId });
    if (r.attemptId !== resumedId && r.binding?.feature_id === args.featureId && r.result?.schema === 'pi.feature-validation/v1' && r.review)
      reviews.push(r);
  }
  const obligations = findingObligations(reviews.sort((a, b) => String(a.recordedAt).localeCompare(String(b.recordedAt)))
    .map(r => ({ result: { conductor: { review: r.review } } })));
  return { checkpoints, reviewTasks, obligations };
  }, { fresh: memo?.fresh });
  return { feature, before, design, traceability, ...derived };
}

// Scaffold's per-requirement coverage (scaffold.requirements/v1). Throws when any requirement is not
// `satisfied`: unmapped, missing, unresolved and stale coverage all block, each named with its roles.
async function requirementTraceability(repository, featureId, options) {
  const response = await scaffoldTasks({ operation: 'requirements', feature_id: featureId }, { directory: repository }, options.scaffoldOptions);
  requireValue(response.ok, 'Cannot read requirement coverage: ' + (response.message ?? 'invalid response'));
  const view = response.data;
  const outstanding = view.requirements.filter(r => r.evidence?.status !== 'satisfied');
  requireValue(!view.coverage.problems.length && !outstanding.length,
    'REQUIREMENT_EVIDENCE_INCOMPLETE: every feature requirement needs applicable implementation and verification ' +
    'evidence before final validation. ' + [...view.coverage.problems, ...outstanding.map(r => {
      const e = r.evidence ?? {};
      const roles = (e.obligations ?? []).filter(o => o.status !== 'satisfied').map(o => o.task_id + ' ' + o.role + ' ' + o.status);
      return r.id + ': ' + (e.status ?? 'missing') + ' (implementation ' + (e.implementation ?? 'missing') +
        ', verification ' + (e.verification ?? 'missing') + (roles.length ? '; ' + roles.join(', ') : '') + ')';
    })].join('; ') +
    '. Stale evidence follows a design, mapping or history change. If a corrective issue changed a requirement\'s ' +
    'contributors or verifiers, rebind_requirement_evidence re-records evidence whose own review verified it; after a ' +
    'rebase, rewrite_feature_history carries it onto the rewritten trees; otherwise re-run the affected issue. ' +
    'Validation itself never re-binds, waives or marks anything satisfied');
  return view.requirements.map(r => ({
    id: requirementObligationId(r.id), requirement: r.id, text: r.text, status: r.evidence.status,
    independent_verification: r.evidence.independent_verification,
    evidence: r.evidence.obligations.map(o => ({ task: o.task_id, role: o.role, status: o.status, ...(o.evidence ?? {}) })),
  }));
}

// Pin policy before any command runs. The public receipt stays unchanged.
function intent(record, review) {
  return { attempt_id: record.attemptId, binding: record.binding, policy: {
    issuer: TASK_ISSUER, schema: record.result.schema,
    checks: record.plan.checks.map(check => check.name), review,
  } };
}

function handoff(record, reference) {
  if (record.result.status === 'PASSED') {
    const review = record.review;
    requireValue(review?.schema === 'review.result/v1' && review.status === 'APPROVED' &&
      review.reason === 'REVIEW_COMPLETED' && review.review_id &&
      review.baseRef === record.binding.baseline && review.headRef === record.binding.head,
    'Matching independent feature review required');
  }
  return { ...record.result, attempt_id: record.attemptId, binding: record.binding, reference,
    checks: record.checks, review: record.review ?? null, message: record.result.message ?? '' };
}
function assembledRequirements(pre, args) {
  const feature = { ...pre.feature, tasks: pre.reviewTasks };
  return featureRequirements(feature, pre.design) + foreignHistoryRequirements(pre.feature) + (
    '\n\nPersisted feature obligations: ' + JSON.stringify(pre.obligations) +
    '\nOpen obligations requiring explicit assessment (feature-level and task-level): ' +
    JSON.stringify(obligationsToAssess(pre.reviewTasks, pre.obligations).map(({ id, text, path }) => ({ id, text, path }))) +
    '\nExplicitly assess every open ID using obligation_assessments with disposition verified and concrete evidence; agent claims do not close findings.' +
    '\nRequirement obligations: ' + JSON.stringify(pre.traceability) +
    '\nEvery canonical feature requirement above must be assessed by its exact id (requirement:<id>) with disposition ' +
    'verified and concrete evidence against the whole approved change range. Recorded task evidence is an association ' +
    'with a passing attempt, not proof of correctness; not_applicable never waives a requirement.');
}
const requirementIds = pre => pre.traceability.map(r => ({ id: r.id }));
export async function validateFeature(args, context = {}, options = {}) {
  let repository, startedReference, reference, record, monitor, started = false;
  const totalClock = stopwatch();
  const checkTimings = [], rechecks = { count: 0, ms: 0 };
  const cache = createPreconditionCache();
  let reviewMs = null;
  // Every full precondition derivation in this run is timed, including the initial
  // and post-authorization ones, so the recorded cost is complete up to the last
  // derivation before the receipt is retained.
  // The immutable authentication is reused between derivations while its inputs are
  // unchanged. The first and the last derivation before retention always recompute
  // it in full (`fresh`), so persistent changes are still caught before a receipt exists.
  const derive = async (repo, deriveArgs, deriveOptions, { fresh = false } = {}) => {
    const clock = stopwatch();
    try { return await featurePreconditions(repo, deriveArgs, deriveOptions, { cache, fresh }); }
    finally { rechecks.count += 1; rechecks.ms += clock.elapsed(); }
  };
  const currentTimings = () => featureTimings({ checks: checkTimings, reviewMs, totalMs: totalClock.elapsed(), rechecks,
    cache: preconditionCacheStats(cache) });
  try {
    context.abort?.throwIfAborted();
    const plan = planFor(args);
    repository = path.resolve(git(context.directory, ['rev-parse', '--show-toplevel']));
    const pre = await derive(repository, args, options, { fresh: true });
    const binding = { feature_id: args.featureId, design_ref: args.designRef, baseline: args.featureBaseRef,
      head: args.headRef, tree: pre.before.tree, branch: args.branch, task_revision: pre.feature.task_revision,
      plan_digest: digest(JSON.stringify(plan)) };
    const requirements = assembledRequirements(pre, args);
    const reviewTasks = pre.reviewTasks;
    if (args.resumeEvidenceRef) {
      record = await readFeatureEvidence(repository, args.resumeEvidenceRef);
      requireValue(record.scopedTaskChecks === true && Array.isArray(record.obligations), 'Unsupported feature verification format');
      const expectedRequirements = assembledRequirements(pre, args);
      requireValue(record.requirements === expectedRequirements, 'Approved feature requirements changed');
      authenticateFeatureRecord(record, binding, plan, pre.feature.tasks, expectedRequirements, undefined,
        reviewTasks, requirementIds(pre));
      // Idempotent Scaffold recording handles loss of the original confirmation.
      const current = pre.feature.validation;
      requireValue(current?.current === record.attemptId, 'Result is superseded; run a new validation');
      await lifecycle(repository, 'validation-record', args.featureId, handoff(record, args.resumeEvidenceRef), options);
      const post = await derive(repository, args, options, { fresh: true });
      requireValue(stable(pre.before, post.before) && equal(pre.feature.tasks, post.feature.tasks), 'Source/state changed during recovery');
      return { ...record.result, evidenceRef: args.resumeEvidenceRef, binding, recovered: true, checks: record.checks, review: record.review };
    }
    requireValue(await options.authorize?.({ repository, binding, plan }), 'Explicit feature verification authorization required');
    context.abort?.throwIfAborted();
    const confirmed = await derive(repository, args, options);
    requireValue(equal(confirmed.feature.tasks, pre.feature.tasks) && stable(pre.before, confirmed.before), 'Source/state changed during authorization');
    monitor = monitorTrackedInputs(repository);
    record = { attemptId: randomUUID(), binding, plan, tasks: pre.feature.tasks, requirements,
      obligations: pre.obligations, scopedTaskChecks: true,
      before: pre.before, after: pre.before, checkpoints: pre.checkpoints, checks: [], review: null,
      result: result('BLOCKED', { message: 'INTERRUPTED_OR_RUNNING' }) };
    startedReference = await retainFeatureEvidence(repository, record);
    await lifecycle(repository, 'validation-start', args.featureId, intent(record, true), options);
    started = true;
    await options.interrupt?.('beforeChecks');
    const unchanged = async ({ fresh = false } = {}) => {
      monitor.assert();
      context.abort?.throwIfAborted();
      const current = await derive(repository, args, options, { fresh });
      requireValue(stable(pre.before, current.before) && equal(pre.feature.tasks, current.feature.tasks) &&
        current.feature.validation?.current === record.attemptId, 'Source, task graph or active validation changed; reconcile');
      record.after = current.before;
    };
    for (const check of plan.checks) {
      const checkClock = stopwatch();
      monitor.mark('check', check.name);
      const output = await runCheck(check.command, { cwd: repository, signal: context.abort, timeoutMs: plan.timeoutMs });
      checkTimings.push({ name: check.name, started_at: checkClock.startedAt, duration_ms: checkClock.elapsed() });
      record.checks.push({ name: check.name, definition: check, ...output, meaningful: meaningful(check, output) });
      await unchanged();
      if (output.problem || output.exit_code === null) {
        record.result = result('BLOCKED', { message: 'Check indeterminate: ' + (output.problem ?? check.name) }); break;
      }
      if (output.exit_code !== 0) { record.result = result('NEEDS_DESIGN', { message: 'Project check failed: ' + check.name }); break; }
      if (!record.checks.at(-1).meaningful) { record.result = result('BLOCKED', { message: 'Meaningful coverage not established: ' + check.name }); break; }
    }
    if (record.checks.length === plan.checks.length && record.checks.every(c => c.meaningful)) {
      await options.interrupt?.('beforeReview');
      const reviewClock = stopwatch();
      monitor.mark('review');
      const review = await reviewChanges({ ...plan.review, repository, baseRef: binding.baseline, headRef: binding.head,
        requirements: reviewScope(requirements, record.checks) }, context, options.reviewOptions);
      reviewMs = reviewClock.elapsed();
      record.review = { ...review, requirementsDigest: digest(reviewScope(requirements, record.checks)) };
      await unchanged();
      // Answers to the feature's other obligations are theirs alone, never a requirement's alternative spelling.
      const unassessed = unverifiedRequirements(requirementIds(pre), review,
        obligationsToAssess(reviewTasks, pre.obligations).map((o) => o.id));
      record.result = result(review.status === 'APPROVED' && featureObligationsVerified(reviewTasks, review) &&
        obligationsVerified({ deliveryContext: { obligations: pre.obligations } }, review) && !unassessed.length
        ? 'PASSED' : review.status === 'CHANGES_REQUESTED' ? 'NEEDS_DESIGN' : 'BLOCKED',
        { message: review.status === 'APPROVED' && unassessed.length ? describeUnverifiedRequirements(unassessed)
          : review.reason ?? review.message ?? 'Independent review indeterminate' });
    }
    monitor.mark('retention');
    await unchanged({ fresh: true });
    await options.interrupt?.('beforeRetention');
    // Additive telemetry in its own top-level field; not part of any authenticated comparison.
    record.timings = currentTimings();
    // Ignored metadata-only notifications stay visible in the receipt.
    if (monitor.total()) record.monitorDiagnostics = monitor.diagnostics();
    reference = await retainFeatureEvidence(repository, record);
    await options.interrupt?.('afterRetention');
    await unchanged();
    await lifecycle(repository, 'validation-record', args.featureId, handoff(record, reference), options);
    await options.interrupt?.('afterCompletion');
    await unchanged();
    return { ...record.result, binding, evidenceRef: reference, startedReference, checks: record.checks, review: record.review };
  } catch (error) {
    const blocked = result('BLOCKED', { message: error.message, ...codeOf(error), ...(reference ? { evidenceRef: reference } : {}),
      ...(startedReference ? { startedReference } : {}), recovery: 'Inspect Scaffold, actual Git state and retained feature evidence; never infer success from interruption' });
    if (repository && started) {
      // Preserve diagnostics without overwriting a retained PASSED receipt needed for recovery.
      try {
        // Failed and interrupted runs keep the timing evidence gathered so far.
        const failed = { ...record, result: result('BLOCKED', { message: error.message }),
          timings: currentTimings(), after: await snapshot(repository),
          ...(monitor?.total() ? { monitorDiagnostics: monitor.diagnostics() } : {}) };
        const failureRef = await retainFeatureEvidence(repository, failed);
        blocked.diagnosticEvidenceRef = failureRef;
        // A post-retention interruption may have succeeded; leave that intent recoverable.
        if (!reference) await lifecycle(repository, 'validation-record', args.featureId, handoff(failed, failureRef), options);
        else if (!(await snapshot(repository)).clean || git(repository, ['rev-parse', 'HEAD']) !== record.binding.head)
          await lifecycle(repository, 'validation-invalidate', args.featureId, { reason: error.message }, options);
      } catch { /* The retained intent remains authoritative as interrupted, never successful. */ }
    }
    return blocked;
  } finally { monitor?.close(); }
}

// Mechanical final gate: authenticate every task checkpoint, then run the approved build, test and
// integration checks with the same "meaningful output" rule as validate_feature. There is NO agent
// review. The result is recorded in Scaffold as a checks-only result (schema pi.feature-checks/v1):
// PASSED makes the feature "checked", never "verified", because nothing reviewed it as a whole.
// Scaffold only records PASSED-with-a-review as "verified", so this gate can never claim that state.
// A feature that is already "verified" at this head is left exactly as it is (the checks still run
// and their evidence is retained), so a cheap rerun cannot downgrade a reviewed result.
// validate_feature itself is unchanged and remains available.
const checksResult = (status, fields = {}) => ({ schema: 'pi.feature-checks/v1', status, mode: 'checks-only', ...fields });
// The exact field set Scaffold's validation-record accepts; `mode` is pipeline-side only.
const checksHandoff = (record, reference) => ({ schema: record.result.schema, attempt_id: record.attemptId,
  binding: record.binding, status: record.result.status, reference, checks: record.checks, review: null,
  message: record.result.message ?? '' });
export async function runFeatureChecks(args, context = {}, options = {}) {
  let repository, reference, record, monitor, started = false, recording = false, recorded = false;
  const totalClock = stopwatch();
  const checkTimings = [], rechecks = { count: 0, ms: 0 };
  const cache = createPreconditionCache();
  const derive = async (repo, deriveArgs, deriveOptions, { fresh = false } = {}) => {
    const clock = stopwatch();
    try { return await featurePreconditions(repo, deriveArgs, deriveOptions, { cache, fresh }); }
    finally { rechecks.count += 1; rechecks.ms += clock.elapsed(); }
  };
  const currentTimings = () => featureTimings({ checks: checkTimings, reviewMs: null, totalMs: totalClock.elapsed(), rechecks,
    cache: preconditionCacheStats(cache) });
  try {
    context.abort?.throwIfAborted();
    const plan = planFor(args, { review: false });
    repository = path.resolve(git(context.directory, ['rev-parse', '--show-toplevel']));
    const pre = await derive(repository, args, options, { fresh: true });
    const binding = { feature_id: args.featureId, design_ref: args.designRef, baseline: args.featureBaseRef,
      head: args.headRef, tree: pre.before.tree, branch: args.branch, task_revision: pre.feature.task_revision,
      plan_digest: digest(JSON.stringify(plan)) };
    requireValue(await options.authorize?.({ repository, binding, plan }), 'Explicit feature verification authorization required');
    context.abort?.throwIfAborted();
    const confirmed = await derive(repository, args, options);
    requireValue(equal(confirmed.feature.tasks, pre.feature.tasks) && stable(pre.before, confirmed.before), 'Source/state changed during authorization');
    // A validation that finished while authorization was pending (tasks and source unchanged) could be
    // "verified" by now; starting an attempt over it would replace it, so refuse rather than decide on stale state.
    requireValue(equal(pre.feature.validation, confirmed.feature.validation), 'Validation state changed during authorization; rerun');
    // A reviewed "verified" result, or the user's "accepted" sign-off, outranks a checks-only one at this head:
    // leave Scaffold untouched, or a cheap rerun would start a new attempt and cancel it.
    const standing = confirmed.feature.validation?.status;
    recording = !['verified', 'accepted'].includes(standing);
    monitor = monitorTrackedInputs(repository);
    record = { attemptId: randomUUID(), binding, plan, tasks: pre.feature.tasks, checkpoints: pre.checkpoints,
      before: pre.before, after: pre.before, checks: [], review: null,
      result: checksResult('BLOCKED', { message: 'INTERRUPTED_OR_RUNNING' }) };
    if (recording) {
      await lifecycle(repository, 'validation-start', args.featureId, intent(record, false), options);
      started = true;
    }
    await options.interrupt?.('beforeChecks');
    const unchanged = async ({ fresh = false } = {}) => {
      monitor.assert();
      context.abort?.throwIfAborted();
      const current = await derive(repository, args, options, { fresh });
      // While recording, this attempt must still be Scaffold's active one; otherwise nothing may have touched it.
      requireValue(stable(pre.before, current.before) && equal(pre.feature.tasks, current.feature.tasks) &&
        (recording ? current.feature.validation?.current === record.attemptId
          : equal(pre.feature.validation, current.feature.validation)),
        'Source, task graph or validation state changed; reconcile');
      record.after = current.before;
    };
    for (const check of plan.checks) {
      const checkClock = stopwatch();
      monitor.mark('check', check.name);
      const output = await runCheck(check.command, { cwd: repository, signal: context.abort, timeoutMs: plan.timeoutMs });
      checkTimings.push({ name: check.name, started_at: checkClock.startedAt, duration_ms: checkClock.elapsed() });
      record.checks.push({ name: check.name, definition: check, ...output, meaningful: meaningful(check, output) });
      await unchanged();
      if (output.problem || output.exit_code === null) {
        record.result = checksResult('BLOCKED', { message: 'Check indeterminate: ' + (output.problem ?? check.name) }); break;
      }
      if (output.exit_code !== 0) { record.result = checksResult('NEEDS_DESIGN', { message: 'Project check failed: ' + check.name }); break; }
      if (!record.checks.at(-1).meaningful) { record.result = checksResult('BLOCKED', { message: 'Meaningful coverage not established: ' + check.name }); break; }
    }
    if (record.checks.length === plan.checks.length && record.checks.every(c => c.meaningful))
      record.result = checksResult('PASSED', { message: 'Build and tests passed with meaningful output. No independent feature review was performed.' });
    monitor.mark('retention');
    await unchanged({ fresh: true });
    await options.interrupt?.('beforeRetention');
    record.timings = currentTimings();
    if (monitor.total()) record.monitorDiagnostics = monitor.diagnostics();
    record.scaffoldRecorded = recording;
    reference = await retainFeatureEvidence(repository, record);
    await options.interrupt?.('afterRetention');
    await unchanged();
    if (recording) {
      await lifecycle(repository, 'validation-record', args.featureId, checksHandoff(record, reference), options);
      recorded = true;
    }
    await options.interrupt?.('afterCompletion');
    await unchanged();
    const scaffold = recording
      ? { recorded: true, validation_status: { PASSED: 'checked', NEEDS_DESIGN: 'failed', BLOCKED: 'blocked' }[record.result.status] }
      : { recorded: false, validation_status: standing, reason: standing === 'accepted'
        ? 'Already accepted by the user at this head; left unchanged'
        : 'Already verified by a reviewed validation at this head; left unchanged' };
    return { ...record.result, binding, evidenceRef: reference, checks: record.checks, review: null, scaffold };
  } catch (error) {
    const blocked = checksResult('BLOCKED', { message: error.message, ...codeOf(error), ...(reference ? { evidenceRef: reference } : {}),
      recovery: 'Inspect actual Git state and Scaffold; an interrupted check run proves nothing, so rerun run_feature_checks' });
    if (repository && record) {
      // Keep diagnostics whenever a run was in progress. Then make Scaffold agree with the BLOCKED result
      // this run returns, but only for this run's own attempt: one that has since been superseded (by a
      // reviewed validation, say) is left exactly as it is.
      try {
        const failed = { ...record, result: checksResult('BLOCKED', { message: error.message }),
          timings: currentTimings(), after: await snapshot(repository), scaffoldRecorded: started,
          ...(monitor?.total() ? { monitorDiagnostics: monitor.diagnostics() } : {}) };
        const failureRef = await retainFeatureEvidence(repository, failed);
        blocked.diagnosticEvidenceRef = failureRef;
        const ours = started && (await state(repository, args.featureId, options)).validation?.current === record.attemptId;
        if (ours && recorded)
          // Already recorded (as "checked", "failed" or "blocked"): it must no longer stand.
          await lifecycle(repository, 'validation-invalidate', args.featureId, { reason: error.message }, options);
        else if (ours) {
          // Never recorded, so close it; if the record had in fact landed (a lost response), invalidate instead.
          try { await lifecycle(repository, 'validation-record', args.featureId, checksHandoff(failed, failureRef), options); }
          catch { await lifecycle(repository, 'validation-invalidate', args.featureId, { reason: error.message }, options); }
        }
      } catch { /* The BLOCKED result is still returned; a dangling attempt is replaced by the next start. */ }
    }
    return blocked;
  } finally { monitor?.close(); }
}

export async function inspectFeatureValidation(args, context = {}, options = {}) {
  try {
    const repository = path.resolve(git(context.directory, ['rev-parse', '--show-toplevel']));
    let refs = args.reference ? [args.reference] : [];
    if (!args.reference) {
      requireValue(args.featureId, 'featureId or reference is required');
      const listed = await scaffoldTasks({ operation: 'list', feature_id: args.featureId }, { directory: repository }, options.scaffoldOptions);
      requireValue(listed.ok, 'Cannot inspect Scaffold: ' + (listed.message ?? 'invalid state'));
      refs = (listed.data.feature.validation?.history ?? []).filter(h => h.event === 'finished').map(h => h.result.reference);
    }
    const results = [];
    for (const reference of refs) {
      const record = await readFeatureEvidence(repository, reference, args.featureId ? { featureId: args.featureId } : undefined);
      if (args.featureId && record.binding?.feature_id !== args.featureId) continue;
      let applicable = false, reason;
      const checksOnly = record.result?.schema === 'pi.feature-checks/v1';
      try {
        // Checks-only records have no review or obligations to authenticate; they apply while Scaffold still
        // holds that attempt as the current one, bound to the same graph revision.
        requireValue(checksOnly || (record.scopedTaskChecks === true && Array.isArray(record.obligations)), 'Unsupported feature verification format');
        const b = record.binding;
        const args = { featureId: b.feature_id, designRef: b.design_ref, branch: b.branch, featureBaseRef: b.baseline, headRef: b.head, resumeEvidenceRef: reference };
        const pre = await featurePreconditions(repository, args, options);
        requireValue(pre.feature.validation?.current === record.attemptId, 'Validation superseded');
        const finished = pre.feature.validation.history.find(event => event.event === 'finished' &&
          event.attempt_id === record.attemptId && event.result.reference === reference);
        requireValue(finished, 'Current validation receipt mismatch');
        requireFeaturePass(pre.feature, finished, record);
        if (checksOnly) {
          requireValue(record.result.status === 'PASSED' && b.task_revision === pre.feature.task_revision &&
            ['checked', 'accepted'].includes(pre.feature.validation.status), 'Checks-only result is not the current passed result');
          applicable = true;
          results.push({ reference, record, kind: 'checks-only', applicable });
          continue;
        }
        authenticateFeatureRecord(record, { ...b, task_revision: pre.feature.task_revision }, record.plan,
          pre.feature.tasks, assembledRequirements(pre, args),
          undefined, pre.reviewTasks, requirementIds(pre));
        applicable = true;
      } catch (error) { reason = error.message; }
      results.push({ reference, record, ...(checksOnly ? { kind: 'checks-only' } : {}), applicable, ...(reason ? { reason } : {}) });
    }
    return { ok: true, results };
  } catch (error) { return { ok: false, message: error.message }; }
}
