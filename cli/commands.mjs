import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { text } from "node:stream/consumers";
import { DEFAULT_TASK_REVIEW_MODEL } from "../src/lib/review/client.mjs";
import { resolveRoutes } from "../src/lib/review/routing.mjs";
import { createValidator, deliveryTools } from "../src/registry.mjs";
import { createInvoker, projectDirectory, toolList } from "../src/lib/host/invocation.mjs";

const usage = "delivery tools | schema NAME | call NAME (--stdin | --input FILE) | doctor [--review [MODEL]]";
const invalid = (error) => ({ code: 2, body: { error } });

function executable(command, cwd) {
  const dirs = /[/\\]/.test(command) ? [""] : (process.env.PATH ?? "").split(path.delimiter);
  const extensions = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const file = path.resolve(cwd, dir, command + ext);
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch {
        // Continue searching PATH.
      }
    }
  }
  return null;
}

// Mirror review-cli provider selection. Never return credential values or contact a provider.
function reviewCredentials(model) {
  // review-cli skips an empty COPILOT_API_TOKEN, but only falls back from an absent GITHUB_TOKEN.
  const copilot = process.env.COPILOT_API_TOKEN ? ["COPILOT_API_TOKEN"]
    : process.env.GITHUB_TOKEN !== undefined ? ["GITHUB_TOKEN"]
    : ["COPILOT_API_TOKEN", "GITHUB_TOKEN", "GITHUB_COPILOT_API_KEY"];
  const keys = new Map([
    ["openai", ["OPENAI_API_KEY"]], ["opencode", ["OPENCODE_API_KEY"]],
    ["anthropic", ["ANTHROPIC_API_KEY"]], ["ollama", []],
    ["copilot", copilot], ["github-copilot", copilot],
  ]);
  const models = model === undefined
    ? [DEFAULT_TASK_REVIEW_MODEL, ...resolveRoutes().map(route => route.model)]
    : [model];
  const providers = new Set(models
    .map(name => name.includes("/") ? name.split("/")[0].toLowerCase() : "openai"));
  return [...providers].map(provider => {
    const names = keys.get(provider);
    if (!names) return { provider, ok: false, error: "Unsupported review provider" };
    const ok = !names.length || names.some(key => process.env[key]?.trim());
    return ok ? { provider, ok } : { provider, ok, error: "Set " + names.join(" or ") + " at runtime" };
  });
}

function doctor(cwd, count, review) {
  const binaries = {
    git: executable("git", cwd),
    scaffold: executable("scaffold", cwd),
    conductor: executable(process.env.CONDUCTOR_BIN ?? "conductor", cwd),
    executor: executable(process.env.EXECUTOR_BIN ?? "executor", cwd),
    review: executable(process.env.REVIEW_CLI_BIN ?? "review-cli", cwd),
  };
  const git = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  const worktree = git.status === 0 ? git.stdout.trim() : null;
  const ok = Boolean(worktree && count && Object.values(binaries).every(Boolean) &&
    (!review || review.every(check => check.ok)));
  return { code: ok ? 0 : 1, body: { ok, cwd, worktree, binaries, review, tools: count, node: process.version } };
}

export async function run(argv, {
  tools = deliveryTools(), cwd = path.resolve(projectDirectory()), stdin = process.stdin, signal,
} = {}) {
  const [command, name, mode, file] = argv;
  const list = toolList(tools);
  if (command === "tools" && argv.length === 1) return { code: 0, body: { tools: list } };
  if (command === "doctor" && argv.length === 1) return doctor(cwd, list.length);
  if (command === "doctor" && name === "--review" && argv.length <= 3) {
    if (mode !== undefined && (!mode.trim() || mode.startsWith("-") || mode.endsWith("/"))) return invalid(usage);
    return doctor(cwd, list.length, reviewCredentials(mode));
  }
  if (command === "schema" && argv.length === 2) {
    const tool = list.find((item) => item.name === name);
    return tool ? { code: 0, body: tool.inputSchema } : invalid(`Unknown tool: ${name}`);
  }
  if (command !== "call" || !name ||
      !((mode === "--stdin" && argv.length === 3) || (mode === "--input" && argv.length === 4))) {
    return invalid(usage);
  }
  let input;
  try {
    input = JSON.parse(mode === "--stdin" ? await text(stdin) : await readFile(file, { encoding: "utf8", signal }));
  } catch (error) {
    return invalid(`Cannot read JSON input: ${error.message}`);
  }
  const invoke = createInvoker(tools, { cwd, validate: createValidator() });
  const body = await invoke(name, input, { signal });
  return { code: body.isError ? 1 : 0, body };
}
