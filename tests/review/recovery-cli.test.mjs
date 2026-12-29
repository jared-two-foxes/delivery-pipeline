// Cross-repository smoke test. All model calls go to a loopback stub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { automaticResume, currentIdentity } from "../../src/lib/review/recovery.mjs";
import { checkpointDigest, reviewCheckpointPath } from "../../src/lib/review/checkpoint.mjs";
import { reviewRequestV2 } from "../../src/lib/review/client.mjs";

const binary = process.env.REVIEW_RECOVERY_TEST_BIN;
test("real CLI resumes one productive turn with another changed diff prefetched", {
  skip: !binary && "Set REVIEW_RECOVERY_TEST_BIN to the Phase 3 review-cli", timeout: 30000,
}, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "recovery-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = path.join(dir, "repo");
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], {encoding:"utf8"}).trim();
  execFileSync("git", ["init","-q",repo]);
  for (const f of ["a.txt","b.txt"]) await writeFile(path.join(repo,f),"original\n");
  git("add",".");
  git("-c","user.name=Test","-c","user.email=test@example.org","commit","-qm","base");
  for (const f of ["a.txt","b.txt"]) await writeFile(path.join(repo,f),"fixed "+f+"\n");
  const base = git("rev-parse","HEAD");
  const file = path.join(dir,"request.json");
  await writeFile(file, JSON.stringify(reviewRequestV2({repository:repo,base,head:":working",context:"Fix both files",obligations:[]})));
  const turns = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    turns.push(JSON.parse(body));
    const message = turns.length === 1
      ? {tool_calls:[{id:"diff",type:"function",function:{name:"read_diff",arguments:'{"path":"a.txt"}'}}]}
      : {content: JSON.stringify({findings:[],requirements_assessment:{
          disposition:"verified",path:"a.txt",evidence:"Both patches replace original with fixed."}})};
    res.writeHead(200, {"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message}],usage:{}}));
  });
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(() => server.close());
  const args = {reviewCheckpoint:true,reviewModel:"openai/test-model",requirements:"Fix both files",reviewMaxTurns:1};
  const run = async (...extra) => {
    const { stdout } = await promisify(execFile)(binary, ["run","--request",file,"--format","json",
      "--base-url","http://127.0.0.1:"+server.address().port+"/v1","--model",args.reviewModel,
      "--prefetch-diffs",'["b.txt"]',"--resume-identity",currentIdentity(args), ...extra],
      {env:{...process.env,OPENAI_API_KEY:"fixture"}}).catch(e => { if (e.code === 3) return e; throw e; });
    return JSON.parse(stdout);
  };
  const checkpoint = reviewCheckpointPath(dir);
  const review = await run("--max-turns","1","--checkpoint",checkpoint);
  assert.equal(review.reason,"LIMIT_EXCEEDED");
  const source = {head:base,tree:"unchanged",digest:"same"};
  const eligible = await automaticResume({input:'{"operations":[]}',reviewMaxTurns:2}, {
    args, reviewCheckpointDigest:await checkpointDigest(dir), request:{output_directory:dir},
    result:{conductor:{review}},before:source,after:source,reviewSnapshot:source,
  });
  assert.equal(eligible,true);
  const final = await run("--max-turns","2","--resume-from",checkpoint,"--checkpoint",path.join(dir,"next.json"));
  assert.equal(final.status,"APPROVED");
  assert.equal(turns.length,2);
  assert.match(JSON.stringify(turns[0]),/fixed b.txt/);
  assert.match(JSON.stringify(turns[1]),/fixed a.txt/);
});
