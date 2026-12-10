// A real review-cli run on review.request/v2 (SA-701.AC5): the installed binary reviews a one-line change in a
// throwaway repository against a context and two obligations, and must answer each obligation exactly once.
//
// It calls a model, so it is opt-in: set REVIEW_V2_INTEGRATION=1. It skips, with the reason, when review-cli is
// not installed or the provider cannot be reached with the available credentials. REVIEW_CLI_BIN selects the
// binary and REVIEW_V2_INTEGRATION_MODEL the model (default: the task review model).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import {
  DEFAULT_TASK_REVIEW_MODEL,
  REVIEW_REQUEST_V2,
  reviewRequestV2,
  validateReviewResult,
} from "../../src/lib/review/client.mjs";

const binary = process.env.REVIEW_CLI_BIN ?? "review-cli";
const installed = path.isAbsolute(binary)
  ? existsSync(binary)
  : (process.env.PATH ?? "").split(path.delimiter).some((dir) => dir && existsSync(path.join(dir, binary)));
const skip = process.env.REVIEW_V2_INTEGRATION !== "1"
  ? "opt-in: set REVIEW_V2_INTEGRATION=1 to run the real review-cli (calls a model and costs money)"
  : !installed ? "review-cli is not installed (" + binary + " not found; set REVIEW_CLI_BIN)" : false;
// Stops that mean the provider could not be used here, not that the protocol failed.
const UNAVAILABLE = new Set(["AUTHENTICATION_FAILURE", "PROVIDER_PAYMENT_REQUIRED", "NETWORK_FAILURE", "RATE_LIMITED"]);

test("the real review-cli answers every review.request/v2 obligation exactly once", { skip, timeout: 420000 }, async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "pi-review-v2-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = path.join(directory, "repo");
  const git = (...args) => execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", repository]);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  await writeFile(path.join(repository, "greet.mjs"), 'export const greet = (name) => "Hello " + name;\n');
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  await writeFile(path.join(repository, "greet.mjs"), 'export const greet = (name) => "Hello, " + name + "!";\n');
  git("commit", "-qam", "punctuate the greeting");
  const head = git("rev-parse", "HEAD");
  const obligations = [
    { id: "requirement:G1", question: "Does greet(name) now return 'Hello, ' followed by the name and '!'?" },
    { id: "obligation-exports", question: "Does greet.mjs still export greet under the same name?" },
  ];
  const request = reviewRequestV2({
    repository, base, head,
    context: "Task: punctuate the greeting. greet(name) must return 'Hello, <name>!' with a comma and an exclamation mark.",
    obligations,
  });
  assert.equal(request.schema, REVIEW_REQUEST_V2);
  const file = path.join(directory, "request.json");
  await writeFile(file, JSON.stringify(request));
  const run = spawnSync(binary, ["run", "--request", file, "--format", "json",
    "--model", process.env.REVIEW_V2_INTEGRATION_MODEL ?? DEFAULT_TASK_REVIEW_MODEL,
    "--max-turns", "16", "--wall-clock-budget-secs", "300", "--max-cost-usd", "0.50"],
  { encoding: "utf8", timeout: 400000, maxBuffer: 16 * 1024 * 1024 });
  assert.ok(run.stdout, "review-cli wrote no result (exit " + run.status + "): " + String(run.stderr).slice(-2000));
  const result = JSON.parse(run.stdout);
  if (result.status === "INDETERMINATE" && UNAVAILABLE.has(result.reason)) {
    t.skip("the review provider is unavailable here (" + result.reason + "); check provider credentials");
    return;
  }
  validateReviewResult(result, run.status);
  t.diagnostic("review " + result.review_id + ": " + result.status + " " + result.reason + ", " +
    JSON.stringify(result.obligation_assessments));
  assert.equal(result.reason, "REVIEW_COMPLETED", JSON.stringify(result).slice(0, 4000));
  // review-cli's own completion gate holds the review until every obligation has exactly one entry.
  const answered = result.obligation_assessments.map((a) => a.obligation_id);
  assert.deepEqual([...answered].sort(), obligations.map((o) => o.id).sort(), "one assessment per obligation id");
  for (const a of result.obligation_assessments) {
    assert.ok(["verified", "unresolved", "not_applicable"].includes(a.disposition), JSON.stringify(a));
    assert.ok(typeof a.evidence === "string" && a.evidence.trim(), "evidence for " + a.obligation_id);
  }
  assert.equal(result.unanswered_obligations ?? undefined, undefined, "a completed review leaves nothing unanswered");
});
