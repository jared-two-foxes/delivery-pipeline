// Exit 0 only when Scaffold reports an issue in progress in the current repository.
// Any failure exits non-zero, so a caller that cannot tell keeps its normal behaviour.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const installed = join(process.env.HOME ?? "", ".local/share/delivery-pipeline/venv/bin/scaffold");
const scaffold = existsSync(installed) ? installed : "scaffold";
const run = (file, args, cwd) => execFileSync(file, args, { cwd, encoding: "utf8", stdio: "pipe", timeout: 10000 });
// Scaffold reads only the repository root, and the hook may run from a subdirectory.
const root = run("git", ["rev-parse", "--show-toplevel"]).replace(/\r?\n$/, "");
const read = (...args) => JSON.parse(run(scaffold, args, root));

const active = read("feature", "list").features.some(feature =>
  read("feature", "summary", "--feature", feature.id).summary.counts.in_progress > 0);
process.exit(active ? 0 : 1);
