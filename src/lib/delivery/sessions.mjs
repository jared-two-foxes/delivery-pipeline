import { recoveryFor } from './recovery.mjs';

// One bounded skill invocation. Prompts contain identifiers, never raw receipts.
const sessions = {
  'prepare-design': ['init-feature', 'Prepare the scoped design only. Reconcile the current feature before initialization. Stop after design-finish or at a human decision.'],
  'implement-issue': ['implement-task', 'Implement exactly one Scaffold issue. Use its scoped issue and prepare_issue_handoff. Return its checkpoint or blocker.'],
  'resume-issue': ['implement-task', 'Inspect retained work before continuing this issue. Use resume_issue only after prerequisites and authorization. Never reset consumed attempts.'],
  'recover-attempt': ['implement-task', 'Use inspect_issue_attempt to inspect the retained invocation and terminal evidence. Never replay operations or abandon a possibly running process. Recover only this attempt.'],
  checkpoint: ['implement-task', 'Use checkpoint_verified_task with the retained passing receipt and authorized branch policy. Never rerun implementation or review.'],
  'recover-validation': ['feature-delivery', 'Use inspect_feature_validation first. Match this attempt and any retained receipts. Never infer missing checks or blindly retry.'],
  'validate-feature': ['feature-delivery', 'Run only run_feature_checks with the approved project checks and meaningful test marker. Stop if these are missing.'],
};

export function sessionFor({ featureId, action, task, recovery }) {
  if (!Object.hasOwn(sessions, action.kind)) return;
  const [skill, objective] = sessions[action.kind];
  const prompt = [
    `/skill:${skill} Engine dispatch. ${objective}`,
    'Handle only the assigned action and return control. Do not implement another issue, grant human consent, publish or launch another delivery loop.',
    'Use the native tools. If a decision is needed, ask through the host and stop.',
    JSON.stringify({ featureId, action, task, recovery }),
  ].join('\n');
  return { skill, prompt, action, task, recovery };
}

export function previewSession({ featureId, state, action }) {
  if (!Object.hasOwn(sessions, action.kind)) return;
  const recovery = recoveryFor(state, action);
  if (recovery?.kind === 'retry' || recovery?.kind === 'design') return;
  const task = action.taskId && { featureId, taskId: action.taskId, designRef: state.designRef };
  return sessionFor({ featureId, action, task, recovery });
}

export function sessionHandlers(startSession, branchPolicy, checks) {
  return Object.fromEntries(Object.keys(sessions).map(kind => [
    kind, input => {
      const session = sessionFor(input);
      if (branchPolicy && session.skill === 'implement-task')
        session.prompt += '\nUse this checkpoint policy for verified task execution: ' + JSON.stringify(branchPolicy);
      if (checks && kind === 'recover-validation') {
        const { buildCommand, testCommand, testSuccessPattern, integrationChecks, checkTimeoutMs } = checks;
        session.prompt += '\nUse these operator-approved checks when recovering this gate. ' +
          'Inspect the attempt first. This plan does not authorize a retry.\n' +
          JSON.stringify({ buildCommand, testCommand, testSuccessPattern, integrationChecks, checkTimeoutMs });
      }
      return startSession(session, input.signal);
    },
  ]));
}
