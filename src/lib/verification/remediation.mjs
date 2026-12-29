// A prior verdict can direct attention, never approve a different tree.
// Retain the inputs so handoff and seal derive the same scope after Executor runs.
import { isDeepStrictEqual as equal } from "node:util";
import { git } from "../git/tree.mjs";
import { verificationChecks } from "./checks.mjs";
import { authenticNormalized } from "./workflow.mjs";
import { reviewObligations } from "./obligations.mjs";

export function remediationBaseline(previous, args, before, instanceId) {
  const conductor = previous.result?.conductor;
  const review = conductor?.review;
  const prior = previous.args;
  const seen = previous.reviewSnapshot;
  if (!args.previousAttempt || previous.kind || !args.deliveryContext || !prior?.deliveryContext ||
      !JSON.parse(args.input).operations.length || !equal(previous.task, args.task) ||
      (previous.featureInstanceId ?? null) !== (instanceId ?? null) ||
      prior.baseRef !== args.baseRef || !equal(previous.after, before) ||
      !seen || seen.bookkeepingVisible || seen.head !== previous.before?.head ||
      !["tree","head","digest"].every(k => seen[k] && seen[k] === before[k]) ||
      review?.status !== "CHANGES_REQUESTED" || review.reason !== "REVIEW_COMPLETED" ||
      !authenticNormalized(conductor) || !equal(verificationChecks(prior), verificationChecks(args))) return;
  const old = prior.deliveryContext, now = args.deliveryContext;
  if (!["original","design","contractItems","amendments","verification"].every(k => equal(old[k], now[k])) ||
      args.contextUpdates?.some(u => u.kind !== "diagnose")) return;
  const blockers = review.findings.filter(f => f.blocking);
  if (!blockers.length || blockers.some(f => !f.path)) return;
  const obligations = new Set(reviewObligations(args).map(o => o.id));
  const verified = (review.obligation_assessments ?? []).filter(a =>
    a.disposition === "verified" && obligations.has(a.obligation_id) && a.evidence?.trim())
    .slice(0, 8).map(a => [a.obligation_id, a.evidence.slice(0, 400)]);
  return { tree: before.tree, reviewId: review.review_id,
    blockers: [...new Set(blockers.map(f => f.path))].sort(), verified };
}

const oid = /^[a-f0-9]{40}$/;
const sensitive = /(^|[\/_.-])(auth\w*|security|crypto|permissions?|migrations?|schema|api|shared|public|interfaces?|config|package|dependencies|cargo|lock|ci|infra|workflows)([\/_.-]|$)/i;

export function remediationScope(repository, base, prior, tree) {
  if (!prior || ![base, prior.tree, tree].every(id => oid.test(id)) || prior.tree === tree) return;
  try {
    const diff = (from, to, format) => git(repository, ["diff", "--no-renames", "--no-ext-diff",
      "--no-textconv", "-z", format, from, to, "--"]).split("\0").filter(Boolean);
    const changes = diff(prior.tree, tree, "--name-status");
    if (!changes.length || changes.length > 16 || changes.length % 2) return;
    const touched = [];
    for (let i = 0; i < changes.length; i += 2) {
      const file = changes[i + 1];
      if (changes[i] !== "M" || sensitive.test(file) || !/\.(rs|js|mjs|ts|tsx|jsx|py|go|java|md|txt)$/.test(file)) return;
      touched.push(file);
    }
    const current = diff(base, tree, "--name-only");
    if (!current.length || current.length > 20 || !prior.blockers.every(p => current.includes(p)) ||
        !touched.every(p => current.includes(p)) || current.some(p => p.includes("\ufffd"))) return;
    const focus = new Set([...touched, ...prior.blockers]);
    const prefetch = current.filter(p => !focus.has(p) && !sensitive.test(p)).slice(0, 8);
    const data = { previousReview: prior.reviewId, modified: touched, blockingPaths: prior.blockers,
      priorVerified: prior.verified, prefetch };
    if (Buffer.byteLength(JSON.stringify(data)) <= 6144) return data;
  } catch { /* unavailable Git objects or ambiguous changes require ordinary review */ }
}
