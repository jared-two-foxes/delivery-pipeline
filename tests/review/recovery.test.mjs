import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { automaticResume, currentIdentity } from "../../src/lib/review/recovery.mjs";
import { checkpointDigest, reviewCheckpointPath, withReviewCheckpoint, stripInternalReviewArgs } from "../../src/lib/review/checkpoint.mjs";
import { isIncompleteRun } from "../../src/lib/review/adapter.mjs";
import { continuationReviewModel } from "../../src/lib/review/escalation.mjs";
import { remediationScope } from "../../src/lib/verification/remediation.mjs";
import { reviewHandoff } from "../../src/lib/verification/review-evidence.mjs";

async function scratch(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "review-recovery-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  return dir;
}

test("automatic recovery requires a bound checkpoint, unchanged snapshot, progress and headroom", async t => {
  const dir = await scratch(t);
  const args = { reviewCheckpoint: true, reviewModel: "m/a", requirements: "same" };
  const source = { tree:"t", head:"h", digest:"d" };
  const review = { status:"INDETERMINATE", reason:"LIMIT_EXCEEDED" };
  const previous = { args, request:{ output_directory:dir }, reviewSnapshot: source,
    before: source, after: source, result:{ conductor:{ review } } };
  const cp = { version:1, stopped_by:"kernel.session_limit_exceeded", history:[{}],
    fingerprint_parts:{ resume_identity:currentIdentity(args) }, turn:20, tool_call_count:10,
    completion_attempt_count:0, progress:{turns:20,tool_calls:10,distinct_tool_calls:8,completion_attempts:0},
    events:[{event_type:"kernel.tool_completed",details:'{"status":"Succeeded","tool":"read_diff"}'},
      {event_type:"kernel.session_limit_exceeded",details:"exceeded max turns (20)"}] };
  const save = async () => {
    await writeFile(reviewCheckpointPath(dir), JSON.stringify(cp));
    previous.reviewCheckpointDigest = await checkpointDigest(dir);
  };
  await save();
  const retry = { previousAttempt:"receipt", input:'{"operations":[]}', reviewMaxTurns:24 };
  const eligible = (updates = {}) => automaticResume({...retry,...updates}, previous);
  assert.equal(await eligible(), true);
  for (const update of [{reviewResume:false},{reviewModel:"m/b"},{reviewMaxTurns:20},{reviewMaxToolCalls:10},
    {reviewMaxCostUsd:1},{contextUpdates:[{}]},{input:'{"operations":[{}]}'},{reviewProbe:true}])
    assert.equal(await eligible(update), false);
  previous.reviewSnapshot = {...source, tree:"different"};
  assert.equal(await eligible(), false);
  previous.reviewSnapshot = source;
  await writeFile(reviewCheckpointPath(dir), JSON.stringify({...cp,history:[{changed:true}]}));
  assert.equal(await eligible(), false);
  const forced = await withReviewCheckpoint({...retry,reviewResume:true}, async () => previous);
  assert.match(forced.problem,/changed/);
  cp.events.splice(1,0,{event_type:"kernel.session_resumed"});
  await save();
  assert.equal(await eligible(), false);
  cp.events.splice(1,1);
  review.reason = "BUDGET_EXHAUSTED";
  cp.events[1] = {event_type:"kernel.session_budget_exhausted"};
  cp.stopped_by = cp.events[1].event_type;
  await save();
  assert.equal(await eligible({reviewWallClockBudgetSecs:240}), true);
  cp.events[1].details = "estimated_cost_usd exceeded max_cost_usd";
  args.reviewMaxCostUsd = 1;
  cp.usage = {estimated_cost_usd:1.1};
  await save();
  assert.equal(await eligible(), false);
  assert.equal(await eligible({reviewMaxCostUsd:2}), true);
  assert.deepEqual(stripInternalReviewArgs({reviewRemediation:{},reviewResumeDigest:"x"}), {});
});

test("escalation rejects environmental and unknown reasons, duplicate models and dollar exhaustion", () => {
  const stopped = reason => ({status:"INDETERMINATE",reason});
  for (const reason of ["CANCELLED","PROVIDER_PAYMENT_REQUIRED","RATE_LIMITED","NETWORK_FAILURE",
    "AUTHENTICATION_FAILURE","PROVIDER_FAILURE","REVIEW_ENGINE_NOT_AVAILABLE","UNKNOWN"])
    assert.equal(isIncompleteRun(stopped(reason)), false);
  assert.equal(isIncompleteRun(stopped("BUDGET_EXHAUSTED"), 2), false);
  const pick = reason => continuationReviewModel({args:{}, previousResult:{conductor:{review:stopped(reason)}},
    previousArgs:{reviewMaxCostUsd:2,reviewModel:"a",reviewEscalationModels:["a","a","b"]}});
  assert.equal(pick("BUDGET_EXHAUSTED").escalated, false);
  assert.equal(pick("SESSION_STALLED").model, "b");
});

test("remediation compares actual Git trees and keeps blockers out of prefetch", async t => {
  const dir = await scratch(t);
  const git = (...args) => execFileSync("git",args,{cwd:dir,encoding:"utf8"}).trim();
  git("init","-q");
  const tree = async (updates) => {
    for (const [file,content] of Object.entries(updates)) await writeFile(path.join(dir,file),content);
    git("add",".");
    return git("write-tree");
  };
  const base = await tree({"a.js":"old","b.js":"old","c.js":"old","auth.js":"old"});
  const first = await tree({"a.js":"bug","b.js":"change","c.js":"another bug"});
  const prior = {tree:first,blockers:["a.js","c.js"],reviewId:"r",verified:[["R","previous evidence"]]};
  const next = await tree({"a.js":"fixed"});
  const scope = remediationScope(dir,base,prior,next);
  assert.deepEqual(scope.modified,["a.js"]);
  assert.deepEqual(scope.prefetch,["b.js"]);
  assert.equal(remediationScope(dir,base,prior,first),undefined);
  assert.equal(remediationScope(dir,base,prior,await tree({"auth.js":"security"})),undefined);
  assert.equal(remediationScope(dir,base,prior,await tree({"auth.js":"old","new.js":"new"})),undefined);
  const workflow = {request:{output_directory:dir,commands:[{args:["guard",JSON.stringify({args:[],inputs:[]})]}]},
    inputs:{requirements:"review",review:{schema:"review.request/v2",obligations:[{id:"R",question:"ok?"}]}}};
  const handoff = reviewHandoff(workflow,{}, {remediation:scope});
  assert.deepEqual(JSON.parse(handoff.args[1]).args,["--prefetch-diffs",'["b.js"]']);
  assert.match(handoff.text,/previous evidence/);
  assert.deepEqual(JSON.parse(handoff.files[0][1]).obligations,workflow.inputs.review.obligations);
  assert.deepEqual(reviewHandoff(workflow,{}, {remediation:scope,maxBytes:1}),reviewHandoff(workflow,{}));
});
