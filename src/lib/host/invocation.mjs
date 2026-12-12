import { defineTool } from "./tool.mjs";

/** Shared discovery entries. `inputSchema` is the tool's JSON Schema as-is. */
export function toolList(tools) {
  return tools.map((tool) => {
    defineTool(tool);
    return {
      name: tool.name,
      ...(tool.label ? { title: tool.label } : {}),
      description: tool.description,
      inputSchema: tool.parameters,
    };
  });
}

const failed = (message) => ({ content: [{ type: "text", text: message }], isError: true });

// Union schemas report one error per branch; show each distinct message once and keep the reply short.
const describeErrors = (errors) => {
  const lines = [...new Set(errors.map((e) => (typeof e === "string" ? e : `${e.instancePath || "(root)"} ${e.message}`.trim())))];
  const shown = lines.slice(0, 8).join("; ");
  return lines.length > 8 ? `${shown}; (+${lines.length - 8} more)` : shown;
};

/** Validate before dispatch and preserve tool details for adapters that support them. */
export function createInvoker(tools, { cwd, validate } = {}) {
  if (typeof validate !== "function") throw new TypeError("A validate function is required");
  if (typeof cwd !== "string" || !cwd) throw new TypeError("Missing cwd");
  const byName = new Map(tools.map((tool) => [defineTool(tool).name, tool]));
  if (byName.size !== tools.length) throw new Error("Duplicate tool names");

  return async function invoke(name, input = {}, { signal } = {}) {
    const tool = byName.get(name);
    if (!tool) return failed(`Unknown tool: ${name}`);
    const verdict = validate(tool.parameters, input);
    if (verdict !== true && !(Array.isArray(verdict) && verdict.length === 0)) {
      return failed(`Invalid arguments for ${name}: ${describeErrors(Array.isArray(verdict) ? verdict : [String(verdict)])}`);
    }
    try {
      signal?.throwIfAborted();
      return await tool.execute(input, { cwd, signal });
    } catch (error) {
      return failed(`${name} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}

/**
 * The repository a server should operate on. Claude Code sets CLAUDE_PROJECT_DIR (the project root) in a server's
 * environment and does not promise the working directory of a plugin server; other hosts (Pi) start the server
 * in the repository, so the process directory is the fallback. An empty value counts as unset.
 */
export function projectDirectory(env = process.env, cwd = process.cwd()) {
  return env.CLAUDE_PROJECT_DIR || cwd;
}
