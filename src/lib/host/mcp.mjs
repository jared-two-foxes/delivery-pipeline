import { createInvoker } from "./invocation.mjs";
export { toolList as mcpToolList, projectDirectory } from "./invocation.mjs";

/**
 * Build `callTool(name, args, { signal })` returning an MCP CallToolResult.
 *
 * @param tools     host-neutral tools
 * @param options.cwd       working directory every tool runs in
 * @param options.validate  (schema, value) => true | array of errors. Required.
 * @param options.heartbeatMs  progress heartbeat interval while a tool runs (only if the call supplies `progress`).
 */
export function createMcpCaller(tools, { cwd, validate, heartbeatMs = 15000 } = {}) {
  const invoke = createInvoker(tools, { cwd, validate });

  // `progress(n, message)` is supplied only when the client asked for progress (it sent a progressToken).
  // While a tool runs we send a periodic heartbeat: clients such as Pi reset their request timeout on
  // progress, and delivery tools can run for many minutes. A failed notification never fails the call.
  const heartbeat = (name, progress, intervalMs) => {
    if (!progress) return () => {};
    let n = 0;
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const message = `${name} running (${Math.round((Date.now() - startedAt) / 1000)}s)`;
      // Run inside the promise chain so a synchronous throw is swallowed too, not an uncaught exception.
      Promise.resolve().then(() => progress(++n, message)).catch(() => {});
    }, intervalMs);
    timer.unref?.();
    return () => clearInterval(timer);
  };

  return async function callTool(name, args, { signal, progress } = {}) {
    const stop = heartbeat(name, progress, heartbeatMs);
    try {
      const result = await invoke(name, args ?? {}, { signal });
      // No outputSchema is declared. Keep structured details off the MCP wire.
      return { content: result.content, isError: result.isError === true };
    } finally {
      stop();
    }
  };
}
