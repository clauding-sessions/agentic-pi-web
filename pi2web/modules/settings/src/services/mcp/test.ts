// Settings › MCP's Test: pi itself connects one server once (T14.5, T6.5/3,
// T6.5/6), in the control process's bridge (mcp.test, packages/bridge/src/mcp-test.ts)
// with pi's MCP runtime, as `pi mcp list` connects a server: in the real
// agent folder, so an OAuth token is refreshed under pi's own lock, and only
// the entry under test (a project override already merged with its global
// server). It connects in the panel's folder, so a stdio server's relative
// `cwd` resolves there as in a session. The test runs what the entry runs
// (its command, its `!command` values), as a session would. Literal values of
// the entry are masked in what comes back.
import { TO_BRIDGE } from "@pi2web/bridge";
import type { ServerContext } from "@pi2web/server";
import type { McpTestResult } from "@pi2web/shared/mcp-api-types";
import { SECRET_MASK } from "@pi2web/shared/mcp-secrets";
import type { McpServerConfig } from "@pi2web/shared/mcp-types";
import { isRecord } from "@pi2web/shared/is-record";
import { z } from "zod";
import { controlBridge } from "../auth/providers.ts";
import { isCommandConfigValue, mcpToolExposure } from "./validate.ts";

export const MCP_TEST_TIMEOUT_MS = 45_000;
export const MCP_TEST_MAX_TOOLS = 200;
const MAX_TEXT = 2_000;

/** The entry's literal values (env, headers, OAuth secret, URL credentials), to hide wherever pi quotes them. */
function literalValues(config: McpServerConfig): string[] {
  const values: string[] = [];
  const add = (v: unknown) => {
    if (typeof v === "string" && v.length >= 4 && !isCommandConfigValue(v)) values.push(v);
  };
  if ("env" in config && isRecord(config.env)) Object.values(config.env).forEach(add);
  if ("headers" in config && isRecord(config.headers)) for (const v of Object.values(config.headers)) {
    add(v);
    if (typeof v === "string") add(v.replace(/^\S+\s+/, ""));
  }
  if ("oauth" in config && isRecord(config.oauth)) add(config.oauth.clientSecret);
  if ("url" in config && URL.canParse(config.url)) {
    const url = new URL(config.url);
    add(decodeURIComponent(url.password));
    for (const [, v] of url.searchParams) add(v);
  }
  return values.sort((a, b) => b.length - a.length);
}

export function maskLiterals(text: string, config: McpServerConfig): string {
  let out = text;
  for (const value of literalValues(config)) out = out.split(value).join(SECRET_MASK);
  return out.length > MAX_TEXT ? `${out.slice(0, MAX_TEXT - 1)}…` : out;
}

const TestAnswer = z.object({
  state: z.enum(["connected", "needs-auth", "failed"]),
  error: z.string().max(65_536).optional(),
  timedOut: z.literal(true).optional(),
  tools: z.array(z.object({ name: z.string().max(500), description: z.string().max(1_000).optional(), readOnly: z.boolean() })).max(10_000),
  resources: z.literal(true).optional(),
});

let running = 0;
const waiting: (() => void)[] = [];
async function slot<T>(work: () => Promise<T>): Promise<T> {
  // A few at once: each may start a server process.
  if (running >= 4) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await work();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** One connection to `config` by pi, as `name` would connect in `cwd`. */
export function testMcpServer(ctx: ServerContext, name: string, config: McpServerConfig, cwd: string): Promise<McpTestResult> {
  return slot(async () => {
    const startedAt = Date.now();
    const base = () => ({ durationMs: Date.now() - startedAt, testedAt: Date.now(), ...("command" in config ? { cwd } : {}) });
    const bridge = await controlBridge(ctx);
    const answer = bridge
      ? await bridge.request(TO_BRIDGE.mcpTest, { name, config, cwd, timeoutMs: MCP_TEST_TIMEOUT_MS }, TestAnswer, MCP_TEST_TIMEOUT_MS + 15_000).catch(() => undefined)
      : undefined;
    if (!answer) return { state: "failed", error: bridge ? "pi could not run the test" : "pi's bridge is not connected", tools: [], toolCount: 0, ...base() };
    if (answer.timedOut) return { state: "failed", error: "The server did not answer in time", timedOut: true, tools: [], toolCount: 0, ...base() };
    const tools = answer.tools.slice(0, MCP_TEST_MAX_TOOLS).map((tool) => ({
      name: tool.name,
      ...(tool.description ? { description: maskLiterals(tool.description, config) } : {}),
      readOnly: tool.readOnly,
      exposure: mcpToolExposure(config, tool.name),
    }));
    const [message, ...stderrLines] = (answer.error ?? "").split("\n");
    return {
      state: answer.state,
      ...(answer.state !== "connected" && message ? { error: maskLiterals(message, config) } : {}),
      ...(answer.state === "failed" && stderrLines.length > 0 ? { stderr: maskLiterals(stderrLines.join("\n"), config) } : {}),
      tools,
      toolCount: answer.tools.length,
      ...(answer.resources ? { resources: true as const } : {}),
      ...base(),
    };
  });
}
