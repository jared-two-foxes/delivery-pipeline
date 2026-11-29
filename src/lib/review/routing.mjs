// Choose the starting review model from how big the change is. A cheap model that needs many turns to
// converge on a large change can cost more than a stronger one that converges quickly, so large changes
// start higher. Configured with REVIEW_MODEL_ROUTES, a JSON array ordered weakest to strongest:
//   [{"model":"opencode/gpt-6.1-sol","minLines":400,"minFiles":8},
//    {"model":"opencode/gpt-6.2-astra","minLines":1500,"minRequirementsBytes":60000}]
// The last route with any threshold met wins; none met leaves the normal default. When the variable is
// unset the built-in DEFAULT_ROUTES apply; set it to [] to turn routing off.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const THRESHOLDS = ["minFiles", "minLines", "minRequirementsBytes"];
const invalid = message => Object.assign(new Error("REVIEW_MODEL_ROUTES " + message), { reason: "INVALID_CONFIGURATION" });

// Starting points chosen from the opencode catalogue (non-Anthropic, tool-capable, probed): small changes keep
// the caller's model; large or heavily specified ones start on a stronger tier. Tune from review telemetry.
export const DEFAULT_ROUTES = [
  { model: "opencode/gpt-6.2-sol", minLines: 400, minFiles: 8 },
  { model: "opencode/gpt-6.2-astra", minLines: 1500, minRequirementsBytes: 60000 },
];

export const resolveRoutes = (env = process.env) =>
  env.REVIEW_MODEL_ROUTES === undefined ? DEFAULT_ROUTES : parseRoutes(env.REVIEW_MODEL_ROUTES);

export function parseRoutes(raw) {
  if (raw == null || !String(raw).trim()) return [];
  let routes;
  try { routes = JSON.parse(raw); } catch { throw invalid("is not valid JSON"); }
  if (!Array.isArray(routes) || routes.length > 8) throw invalid("must be an array of at most 8 routes");
  for (const route of routes) {
    if (!route || typeof route.model !== "string" || !route.model.trim() || route.model.length > 512 ||
        route.model.includes("\0")) throw invalid("routes need a nonempty model");
    const set = THRESHOLDS.filter(k => route[k] !== undefined);
    if (!set.length || set.some(k => !Number.isSafeInteger(route[k]) || route[k] < 1) ||
        Object.keys(route).some(k => k !== "model" && !THRESHOLDS.includes(k)))
      throw invalid("routes need at least one positive integer threshold of " + THRESHOLDS.join(", "));
  }
  return routes;
}

export function routeModel(routes, size) {
  const met = route => (route.minFiles !== undefined && size.files >= route.minFiles) ||
    (route.minLines !== undefined && size.lines >= route.minLines) ||
    (route.minRequirementsBytes !== undefined && size.requirementsBytes >= route.minRequirementsBytes);
  return routes.findLast(met)?.model;
}

// Files and changed lines between `base` and `head` (":working" = the working tree, tracked files plus
// non-ignored untracked ones counted as whole files). Unknown on any git failure, which routes nothing.
export async function changeSize(repository, base, head, requirements = "") {
  const size = { files: 0, lines: 0, requirementsBytes: Buffer.byteLength(requirements) };
  try {
    const git = async args => (await run("git", ["-C", repository, ...args], { maxBuffer: 16 * 1024 * 1024 })).stdout;
    const diff = await git(["diff", "--numstat", "--no-ext-diff", "--no-textconv", base, ...(head === ":working" ? [] : [head]), "--"]);
    for (const line of diff.split("\n").filter(Boolean)) {
      const [added, deleted] = line.split("\t");
      size.files += 1; size.lines += (Number(added) || 0) + (Number(deleted) || 0);
    }
    if (head === ":working")
      size.files += (await git(["ls-files", "--others", "--exclude-standard", "-z"])).split("\0").filter(Boolean).length;
  } catch { /* leave what was measured */ }
  return size;
}
