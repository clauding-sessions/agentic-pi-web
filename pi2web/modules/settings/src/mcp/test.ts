// Settings › MCP's Test: pi itself connects one server once (`pi mcp list
// --json`, which connects every enabled server and reports its state, tools
// and error). pi has no option for one server or another mcp.json, so each
// test gets a private agent dir (mkdtemp, 0700) whose mcp.json holds that one
// entry as pi would load it (a project override already merged with its
// global server), with links to the user's mcp-auth.json, auth.json and
// models.json (pi reads and refreshes tokens through them, under its own lock
// on the real file). pi runs in the panel's folder, so a stdio server's
// relative `cwd` resolves there as in a session; the private agent dir holds
// no trust decision, so the folder's own `.pi/mcp.json` is not read. The test
// runs what the entry runs (its command, its `!command` values), as a session
// would. The folder is removed afterwards; literal values of the entry are
// masked in what comes back.
import { access, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerContext } from "@pi2web/server";
import type { McpTestResult, McpTestState } from "@pi2web/shared/mcp-api-types";
import { SECRET_MASK } from "@pi2web/shared/mcp-secrets";
import type { McpServerConfig } from "@pi2web/shared/mcp-types";
import { isRecord } from "@pi2web/shared/is-record";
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

async function withServerAgentDir<T>(agentDir: string, name: string, config: McpServerConfig, work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "p2w-mcp-"));
  try {
    await writeFile(join(dir, "mcp.json"), JSON.stringify({ mcpServers: { [name]: { ...config, enabled: true } } }), { mode: 0o600 });
    for (const file of ["mcp-auth.json", "auth.json", "models.json", "models-store.json"]) {
      const target = join(agentDir, file);
      if (await access(target).then(() => true, () => false)) await symlink(target, join(dir, file));
    }
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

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
  return slot(() =>
    withServerAgentDir(ctx.config.piAgentDir, name, config, async (dir) => {
      const startedAt = Date.now();
      let run;
      try {
        run = await ctx.processes.cli(["mcp", "list", "--json"], { cwd, timeoutMs: MCP_TEST_TIMEOUT_MS, maxOutputBytes: 4 * 1024 * 1024, env: { PI_CODING_AGENT_DIR: dir, FORCE_COLOR: "0", NO_COLOR: "1" } });
      } catch (error) {
        const timedOut = error instanceof Error && /in time/.test(error.message);
        return { state: "failed", error: timedOut ? "The server did not answer in time" : "pi could not run the test", ...(timedOut ? { timedOut: true } : {}), tools: [], toolCount: 0, durationMs: Date.now() - startedAt, testedAt: Date.now(), ...("command" in config ? { cwd } : {}) };
      }
      const durationMs = Date.now() - startedAt;
      let parsed: unknown;
      try {
        parsed = JSON.parse(run.stdout);
      } catch {
        parsed = undefined;
      }
      const report = isRecord(parsed) && Array.isArray(parsed.servers) ? parsed.servers.find((s) => isRecord(s) && s.name === name) : undefined;
      const configError = isRecord(parsed) && Array.isArray(parsed.errors) ? parsed.errors.find((e): e is string => typeof e === "string") : undefined;
      const base = { durationMs, testedAt: Date.now(), ...("command" in config ? { cwd } : {}) };
      if (!isRecord(report)) {
        const reason = configError ?? run.stderr.split("\n").find((l) => l.trim()) ?? "pi did not report the server";
        return { state: "failed", error: maskLiterals(reason.replace(/^.*?mcp\.json: /, ""), config), tools: [], toolCount: 0, ...base };
      }
      const state: McpTestState = report.state === "connected" ? "connected" : report.state === "needs-auth" ? "needs-auth" : "failed";
      const names = Array.isArray(report.tools) ? report.tools.filter((t): t is string => typeof t === "string") : [];
      const tools = names.slice(0, MCP_TEST_MAX_TOOLS).map((tool) => ({ name: tool, readOnly: false, exposure: mcpToolExposure(config, tool) }));
      const error = typeof report.error === "string" ? report.error : undefined;
      const [message, ...stderrLines] = (error ?? "").split("\n");
      return {
        state,
        ...(state !== "connected" && message ? { error: maskLiterals(message, config) } : {}),
        ...(state === "failed" && stderrLines.length > 0 ? { stderr: maskLiterals(stderrLines.join("\n"), config) } : {}),
        tools,
        toolCount: names.length,
        ...(report.resources === true ? { resources: true as const } : {}),
        ...base,
      };
    }),
  );
}
