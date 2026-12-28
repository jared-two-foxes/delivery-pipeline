import { featureAuthorized } from "../scaffold/feature-authorization.mjs";
import { rewriteFeatureHistory } from "./reconciliation.mjs";
import { adoptCommits, inspectDrift } from "./foreign-history.mjs";
import { suspendIssue, resumeIssue } from "./issue-recovery.mjs";
import { prepareIssueHandoff, inspectIssueHandoff, inspectIssueAttempt } from "./issue-context.mjs";
import { rebindFeatureRequirementEvidence } from "./requirement-rebinding.mjs";
import { defineTool, toolResult, withFailureReporting } from "../../lib/host/tool.mjs";

/** Host-neutral tools. `Type` is a TypeBox-style schema builder supplied by the host adapter. */
export function createExecutionRecoveryTools(Type) {
  return [
    ...["suspend", "resume"].map((operation) =>
      withFailureReporting(defineTool({
        name: operation === "suspend" ? "suspend_issue" : "resume_issue",
        label:
          operation === "suspend"
            ? "Suspend issue for design"
            : "Restore suspended issue",
        description:
          operation === "suspend"
            ? "Explicitly park an unfinished recursive issue using saved Git snapshots/stash and return its graph to design. Preserves index, untracked files, receipts and consumed attempts. Without previousAttempt, requires clean source and no existing attempt receipts (zero attempts consumed). Uses the retained overall feature authorization. Never marks implementation verified."
            : "Restore saved issue work onto authenticated completed prerequisite checkpoints and retain a baseline handoff without resetting attempts. Uses the retained overall feature authorization. A conflict blocks and preserves saved work. READY is not PASSED; start the same issue and continue within the approved feature direction. Use execute_and_review with initial checks after zero attempts. Otherwise use continue_execution with the returned previousAttempt.",
        parameters: Type.Object(
          {
            task: Type.Object({
              featureId: Type.String(),
              taskId: Type.String(),
              designRef: Type.String(),
            }),
            branch: Type.String(),
            featureBaseRef: Type.String(),
            defaultBranch: Type.String(),
            protectedBranches: Type.Array(Type.String()),
            ...(operation === "suspend"
              ? {
                  previousAttempt: Type.Optional(Type.String()),
                  reason: Type.String(),
                  suspensionRef: Type.Optional(Type.String()),
                }
              : {
                  suspensionRef: Type.String(),
                  handoffRef: Type.Optional(Type.String()),
                }),
          },
          { additionalProperties: false },
        ),
        async execute(params, host) {
          const result = await (
            operation === "suspend" ? suspendIssue : resumeIssue
          )(
            params,
            { directory: host.cwd, abort: host.signal },
            {
              authorize: async () =>
                featureAuthorized(params, { directory: host.cwd, abort: host.signal }),
            },
          );
          return toolResult(result, { isError: result.status === "BLOCKED" });
        },
      })),
    ),
    withFailureReporting(defineTool({
      name: "prepare_issue_handoff",
      label: "Prepare issue context",
      description:
        "Persist scoped issue context bound to current graph, Git source/index/HEAD and authenticated latest attempt. Context only; no source execution, approval or lifecycle authority. Returns a reference for a fresh session.",
      parameters: Type.Object(
        {
          featureId: Type.String(),
          taskId: Type.String(),
          notes: Type.Optional(
            Type.Object(
              {
                next_action: Type.Optional(Type.String()),
                source_locations: Type.Optional(Type.Array(Type.String())),
                open_questions: Type.Optional(Type.Array(Type.String())),
              },
              { additionalProperties: false },
            ),
          ),
        },
        { additionalProperties: false },
      ),
      async execute(params, host) {
        const result = await prepareIssueHandoff(params, {
          directory: host.cwd,
          abort: host.signal,
        });
        return toolResult(result, { isError: !result.ok || !result.applicable, indent: 0 });
      },
    })),
    ...[
      ["inspect_issue_handoff", inspectIssueHandoff],
      ["inspect_issue_attempt", inspectIssueAttempt],
    ].map(([name, inspect]) =>
      withFailureReporting(defineTool({
        name,
        label:
          name === "inspect_issue_handoff"
            ? "Resume issue context"
            : "Inspect issue continuation",
        description:
          name === "inspect_issue_handoff"
            ? "Read persisted issue context and reauthenticate applicability. Stale handoffs return a refresh instruction, never current context. Grants no execution authority."
            : "Read authenticated versioned context, checks and invocation sequence by receipt reference, without executor input, raw logs or historical request dumps. Grants no approval or execution authority.",
        parameters:
          name === "inspect_issue_handoff"
            ? Type.Object(
                {
                  reference: Type.Optional(Type.String()),
                  featureId: Type.Optional(Type.String()),
                  taskId: Type.Optional(Type.String()),
                },
                { additionalProperties: false },
              )
            : Type.Object(
                { reference: Type.String() },
                { additionalProperties: false },
              ),
        async execute(params, host) {
          const result = await inspect(params, {
            directory: host.cwd,
            abort: host.signal,
          });
          return toolResult(result, { indent: 0 });
        },
      })),
    ),
    withFailureReporting(defineTool({
      name: "rewrite_feature_history",
      label: "Verify and record a rebase",
      description:
        "Recovery after a user-performed rebase of the feature branch BETWEEN tasks (suspend any active task first). Requires a clean feature branch, the ledger's recorded head, the new upstream base, and fresh approved full-project checks plus independent review of the rebased result. Maps every recorded checkpoint and foreign commit onto the rebased commits (none dropped, squashed, split, reordered or added), then records a history-rewrite entry; the previous history stays in the ledger. Never rebases, edits Git or changes task status. Not for commits the ledger has not recorded (use adopt_foreign_commits).",
      parameters: Type.Object({
        featureId: Type.String(),
        designRef: Type.String(),
        branch: Type.String(),
        oldHeadRef: Type.String({ description: "The head the ledger currently records (full SHA)" }),
        upstreamBaseRef: Type.String({ description: "The commit the branch was rebased onto (full SHA)" }),
        headRef: Type.String({ description: "Current HEAD after the rebase (full SHA)" }),
        defaultBranch: Type.String(),
        protectedBranches: Type.Array(Type.String()),
        resumeEvidenceRef: Type.Optional(Type.String()),
        buildCommand: Type.Array(Type.String(), { minItems: 1 }),
        testCommand: Type.Array(Type.String(), { minItems: 1 }),
        testSuccessPattern: Type.String(),
        integrationChecks: Type.Optional(
          Type.Array(
            Type.Object({
              name: Type.String(),
              command: Type.Array(Type.String(), { minItems: 1 }),
              successPattern: Type.String(),
            }),
          ),
        ),
        checkTimeoutMs: Type.Optional(Type.Integer()),
        review: Type.Optional(
          Type.Object({
            model: Type.Optional(Type.String()),
            wallClockBudgetSecs: Type.Optional(Type.Integer({ minimum: 1, maximum: 600 })),
            maxTurns: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
            maxCostUsd: Type.Optional(Type.Number()),
            maxToolCalls: Type.Optional(Type.Integer()),
            maxRepeatedActions: Type.Optional(Type.Integer()),
            maxCompletionAttempts: Type.Optional(Type.Integer()),
          }),
        ),
      }),
      async execute(params, host) {
        const result = await rewriteFeatureHistory(params, { directory: host.cwd, abort: host.signal }, {});
        return toolResult(result, { isError: result.status === "BLOCKED" });
      },
    })),
    withFailureReporting(defineTool({
      name: "adopt_foreign_commits",
      label: "Record user commits in the ledger",
      description:
        "After the user committed changes that are not verified task checkpoints (for example unrelated files committed to clear a dirty tree), record them in the Scaffold ledger between tasks. Requires explicit user approval in chat (there is no dialog: show the user the recorded head, the new head and the commits first, and call this only after they say yes), a clean tree and index, and no active task. Records a history-foreign entry: the commits are NOT verified, are never treated as task checkpoints, and remain in final-validation review scope. Idempotent. Not rebase recovery; never edits Scaffold or rewrites Git. Use inspect_feature_drift first.",
      parameters: Type.Object(
        {
          featureId: Type.String(),
          fromRef: Type.String({ description: "The head the ledger currently records (full SHA)" }),
          toRef: Type.String({ description: "Current clean HEAD to record (full SHA)" }),
        },
        { additionalProperties: false },
      ),
      async execute(params, host) {
        const result = await adoptCommits(
          params,
          { directory: host.cwd, abort: host.signal },
          {
            // The user's yes in the conversation is the approval; no dialog.
            confirm: async () => true,
          },
        );
        return toolResult(result, { isError: result.ok === false });
      },
    })),
    withFailureReporting(defineTool({
      name: "rebind_requirement_evidence",
      label: "Re-bind requirement evidence",
      description:
        "Recovery when final validation blocks with REQUIREMENT_EVIDENCE_INCOMPLETE because requirement evidence is stale after a corrective issue changed a requirement's contributors or verifiers. Re-records an earlier issue's evidence under the current mapping ONLY when that issue is still completed with the same receipt, design and checkpoint tree, still holds the role, and its retained independent review verified exactly that requirement. Reports what was re-bound, what was skipped and why, and what is still outstanding. Never re-runs work, marks anything verified on its own, or changes task status; skipped items need the issue re-run (or rewrite_feature_history after a rebase). Uses the retained feature authority.",
      parameters: Type.Object(
        { featureId: Type.String(), designRef: Type.String() },
        { additionalProperties: false },
      ),
      async execute(params, host) {
        const result = await rebindFeatureRequirementEvidence(params, { directory: host.cwd, abort: host.signal });
        return toolResult(result, { isError: result.ok === false });
      },
    })),
    withFailureReporting(defineTool({
      name: "inspect_feature_drift",
      label: "Inspect feature drift",
      description:
        "Read-only. Classifies how Git relates to the history the Scaffold ledger recorded (authenticated, foreign commits, dirty tree, rewritten history, ledger disagrees with Git, interrupted Git operation, upstream behind) and names the one applicable recovery. Never changes Git, Scaffold or evidence.",
      parameters: Type.Object({ featureId: Type.String() }, { additionalProperties: false }),
      async execute(params, host) {
        const result = await inspectDrift(params, { directory: host.cwd, abort: host.signal });
        return toolResult(result, { isError: result.ok === false });
      },
    })),
  ];
}
