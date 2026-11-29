import { test } from "node:test";
import assert from "node:assert/strict";
import { deliveryReviewSettings, DEFAULT_TASK_REVIEW_MODEL } from "../../src/lib/review/client.mjs";
import { deliveryReviewStep } from "../../src/lib/verification/workflow.mjs";
import { continuationReviewModel, reviewStoppedIncomplete } from "../../src/lib/review/escalation.mjs";

const chain = ["mid/b", "strong/c"];
const stopped = (reason, status = "INDETERMINATE") => ({ conductor: { review: { status, reason } } });
const pick = (args, previousArgs, previousResult) => continuationReviewModel({ args, previousArgs, previousResult });

test("a review that stopped without a verdict steps to the next model in the chain", () => {
  const first = pick({}, { reviewEscalationModels: chain }, stopped("BUDGET_EXHAUSTED"));
  assert.deepEqual(first, { model: "mid/b", escalated: true, from: DEFAULT_TASK_REVIEW_MODEL });
  const second = pick({}, { reviewModel: "mid/b", reviewEscalationModels: chain }, stopped("LIMIT_EXCEEDED"));
  assert.equal(second.model, "strong/c"); assert.equal(second.from, "mid/b");
  // The continuation may replace the chain; it is otherwise inherited.
  assert.equal(pick({ reviewEscalationModels: ["x/y"] }, { reviewEscalationModels: chain }, stopped("MODEL_FAILURE")).model, "x/y");
  assert.equal(pick({}, { reviewEscalationModels: chain }, { actualResult: stopped("SESSION_STALLED") }).escalated, true);
});

test("an exhausted chain stays on the last model", () => {
  const r = pick({}, { reviewModel: "strong/c", reviewEscalationModels: chain }, stopped("BUDGET_EXHAUSTED"));
  assert.deepEqual(r, { model: "strong/c", escalated: false });
});

test("verdicts and environmental stops never escalate", () => {
  for (const result of [stopped("REVIEW_COMPLETED", "APPROVED"), stopped("REVIEW_COMPLETED", "CHANGES_REQUESTED"),
    ...["AUTHENTICATION_FAILURE", "NETWORK_FAILURE", "PROVIDER_FAILURE", "RATE_LIMITED", "CANCELLED",
      "REVIEW_ENGINE_NOT_AVAILABLE"].map(r => stopped(r)), {}, undefined]) {
    assert.equal(reviewStoppedIncomplete(result), false);
    assert.equal(pick({}, { reviewModel: "m/a", reviewEscalationModels: chain }, result).model, "m/a");
  }
});

test("an explicit reviewModel or reviewResume overrides escalation; no chain means no change", () => {
  const prev = { reviewModel: "m/a", reviewEscalationModels: chain };
  assert.equal(pick({ reviewModel: "me/own" }, prev, stopped("BUDGET_EXHAUSTED")).model, "me/own");
  assert.deepEqual(pick({ reviewResume: true }, prev, stopped("BUDGET_EXHAUSTED")), { model: "m/a", escalated: false });
  assert.equal(pick({}, { reviewModel: "m/a" }, stopped("BUDGET_EXHAUSTED")).escalated, false);
});

test("the escalated model is what the reconstructed review command runs", () => {
  const inputs = { review: { requirements: "/out/requirements.md" }, requirements: "criteria" };
  const step = deliveryReviewStep("/out", { reviewModel: "mid/b", reviewEscalationModels: chain }, inputs, "review-cli");
  assert.equal(step.args[step.args.indexOf("--model") + 1], "mid/b");
});

test("review settings validate the escalation chain", () => {
  assert.doesNotThrow(() => deliveryReviewSettings({ reviewEscalationModels: chain }));
  for (const bad of ["x", [""], [1], ["a\0b"], ["a", "b", "c", "d", "e", "f"]])
    assert.throws(() => deliveryReviewSettings({ reviewEscalationModels: bad }), /reviewEscalationModels/);
});
