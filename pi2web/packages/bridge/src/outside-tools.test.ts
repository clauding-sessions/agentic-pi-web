// Which tools run outside a session's sandbox (T8.1/1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { runsOutsideSandbox } from "./outside-tools.ts";
import type { ToolInfoView } from "./pi-api.ts";

const tool = (name: string, source: string, path: string) => ({ name, description: "", sourceInfo: { source, path } }) as ToolInfoView;
const pi = { getAllTools: () => [tool("bash", "builtin", "<builtin:bash>"), tool("codemode", "builtin", "/pi/extensions/codemode.js"), tool("boil", "local", "/ext/kettle.ts"), tool("Agent", "local", "/bridge/index.ts")] };

test("another extension's tools and MCP run outside; pi's built-ins and the bridge's own tools do not", () => {
  assert.equal(runsOutsideSandbox(pi, "boil", "/bridge/index.ts"), true);
  assert.equal(runsOutsideSandbox(pi, "mcp__github__issues", "/bridge/index.ts"), true);
  assert.equal(runsOutsideSandbox(pi, "mcp", "/bridge/index.ts"), true);
  assert.equal(runsOutsideSandbox(pi, "bash", "/bridge/index.ts"), false);
  assert.equal(runsOutsideSandbox(pi, "codemode", "/bridge/index.ts"), false);
  assert.equal(runsOutsideSandbox(pi, "Agent", "/bridge/index.ts"), false);
});
