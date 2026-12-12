import { fileURLToPath } from "node:url";

// Emit a standalone config or a fragment to merge into an existing config.
// Keep the working directory inherited from OpenCode, not the plugin checkout.
console.log(JSON.stringify({
  $schema: "https://opencode.ai/config.json",
  skills: { paths: [fileURLToPath(new URL("../skills", import.meta.url))] },
  mcp: {
    delivery: {
      type: "local",
      command: [process.execPath, fileURLToPath(new URL("../mcp/start.mjs", import.meta.url))],
      environment: { CLAUDE_PROJECT_DIR: "" },
      enabled: true,
      timeout: 3600000,
    },
  },
}, null, 2));
