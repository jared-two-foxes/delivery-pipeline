import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { reviewRequestV2, REVIEW_REQUEST_V2, reviewStep, validateReviewResult } from "../../src/lib/review/client.mjs";
import { reviewObligations } from "../../src/lib/verification/obligations.mjs";
import { requiredRequirements, unverifiedRequirements } from "../../src/lib/verification/requirements.mjs";
import {
  authenticateWorkflow, deliveryReviewStep, guarded, reviewCondition, taskReviewRequest,
} from "../../src/lib/verification/workflow.mjs";
import { prepareWorkflow } from "../../src/tools/execute-and-review/workflow.mjs";

const context = {
  contractItems: [
    { id: "requirement:R1", requirement: "R1", text: "Do the first thing", roles: ["verify", "contribute"] },
    { id: "requirement:R2", requirement: "R2", text: "Elsewhere", roles: [] },
  ],
  obligations: [
    { id: "finding-1", text: "Fix the parser", status: "open" },
    { id: "finding-2", text: "Already closed", status: "independently_verified" },
    { id: "finding-3", text: "Replaced", status: "open" },
  ],
  amendments: [{ ids: ["finding-3"] }],
};

test("SA-701.1.3 obligations are the task's required requirements and open obligations, by exact id", () => {
  const obligations = reviewObligations({ deliveryContext: context });
  assert.deepEqual(obligations.map((o) => o.id), ["requirement:R1", "finding-1"]);
  assert.match(obligations[0].question, /contribute, verify/);
  assert.match(obligations[0].question, /Do the first thing$/);
  assert.match(obligations[1].question, /Fix the parser$/);
  assert.deepEqual(reviewObligations({}), []);
  assert.deepEqual(reviewObligations(undefined), []);
});

test("a v2 request carries inline context and validated obligations, never a requirements path", () => {
  const request = reviewRequestV2({ repository: "/repo", base: "a".repeat(40), head: ":working", context: "Context text",
    obligations: [{ id: "x", question: "q?", extra: 1 }] });
  assert.deepEqual(request, {
    schema: REVIEW_REQUEST_V2, repository_path: "/repo", base_ref: "a".repeat(40), head_ref: ":working",
    context: "Context text", obligations: [{ id: "x", question: "q?" }],
  });
  assert.ok(!("requirements" in request));
  for (const [ctx, obligations] of [
    ["", []], ["  ", []], ["a\0b", []], ["c", null], ["c", [{ id: "", question: "q" }]],
    ["c", [{ id: "x", question: " " }]], ["c", [{ id: "x", question: "q" }, { id: "x", question: "r" }]],
  ]) assert.throws(() => reviewRequestV2({ repository: "/repo", base: "b", head: ":working", context: ctx, obligations }),
    /Review (context|obligations)/);
});

test("a v2 review step hands review-cli only the request file", () => {
  const settings = { model: "m", budget: 1, turns: 2, limits: [] };
  const v2 = reviewStep("/r.json", reviewRequestV2({ repository: "/repo", base: "b", head: ":working", context: "c", obligations: [] }),
    "c", settings, { program: "p" });
  const v1 = reviewStep("/r.json", { requirements: "/q.md" }, "c", settings, { program: "p" });
  assert.deepEqual(v2.files.map(([file]) => file), ["/r.json"]);
  assert.deepEqual(v1.files.map(([file]) => file), ["/r.json", "/q.md"]);
});

const result = (fields) => ({
  schema: "review.result/v1", status: "INDETERMINATE", reason: "LIMIT_EXCEEDED", review_id: "r1",
  completed_at: "2026-12-10T00:00:00Z", findings: [], obligation_assessments: [], ...fields,
});

test("a result may name its unanswered obligations, which must be unique nonempty ids", () => {
  assert.doesNotThrow(() => validateReviewResult(result({ unanswered_obligations: ["requirement:R1", "finding-1"] }), 3));
  assert.doesNotThrow(() => validateReviewResult(result({}), 3));
  for (const bad of [["a", "a"], [""], [" "], [1], "a"])
    assert.throws(() => validateReviewResult(result({ unanswered_obligations: bad }), 3), /Invalid unanswered obligations/);
});

test("SA-701.scope.post-gate an approval missing a required assessment is still unverified", () => {
  const items = requiredRequirements(context);
  const review = { status: "APPROVED", obligation_assessments: [] };
  assert.deepEqual(unverifiedRequirements(items, review).map((r) => r.id), ["requirement:R1"]);
});

async function prepared(t, extra = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "review-v2-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repository = await realpath(dir);
  const args = { input: '{"operations":[]}', requirements: "criteria", baseRef: "a".repeat(40), ...extra };
  const { request, inputs } = await prepareWorkflow(repository, path.join(repository, "runs"), args, []);
  return { repository, args, workflow: { request, inputs } };
}

test("a prepared attempt sends a v2 request whose context is the review requirements", async (t) => {
  const { repository, args, workflow } = await prepared(t);
  assert.equal(workflow.inputs.review.schema, REVIEW_REQUEST_V2);
  assert.equal(workflow.inputs.review.context, workflow.inputs.requirements);
  assert.deepEqual(authenticateWorkflow(workflow, workflow.request, args, repository), []);
});

test("a tampered v2 request does not authenticate", async (t) => {
  const { repository, args, workflow } = await prepared(t);
  for (const review of [
    { ...workflow.inputs.review, context: "other context" },
    { ...workflow.inputs.review, obligations: [{ id: "x", question: "q" }] },
  ]) assert.throws(() => authenticateWorkflow({ ...workflow, inputs: { ...workflow.inputs, review } },
    workflow.request, args, repository), /Retained tool input mismatch/);
});

test("SA-701.AC2 an attempt retained with a review.request/v1 request still authenticates", async (t) => {
  const { repository, args, workflow } = await prepared(t);
  const directory = workflow.request.output_directory;
  const inputs = { ...workflow.inputs, review: taskReviewRequest(repository, args, directory, "review.request/v1") };
  assert.equal(inputs.review.schema, "review.request/v1");
  const program = JSON.parse(workflow.request.commands.at(-1).args[1]).program;
  const step = deliveryReviewStep(directory, args, inputs, program);
  const request = { ...workflow.request, commands: [...workflow.request.commands.slice(0, -1),
    { ...guarded("review", step.program, step.args, step.files), success_condition: reviewCondition }] };
  assert.deepEqual(authenticateWorkflow({ request, inputs }, request, args, repository), []);
});
