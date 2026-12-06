// Settings › MCP's Test (T14.5, T6.5/3, T6.5/6): pi connects one server once,
// as `pi mcp list` connects each of its servers: pi's own `McpServerConnection`
// with pi's transports, pi's OAuth credential store (tokens refreshed under
// pi's lock in the real agent folder) and pi's provider tokens. Only the
// entry under test connects, in the panel's folder. pi does not export the
// MCP runtime, so it is read from pi's package, as mcp.ts reads the config
// loader; a pi that keeps it elsewhere fails the test with that reason.
// What comes back: the state and error pi recorded, each tool's description
// and read-only hint, whether the server has resources. `serverInfo` is not
// kept by pi's connection.
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { BridgeError } from "./channel.ts";
import { importPiSdk } from "./pi-sdk.ts";
import type { McpTestAnswer, McpTestRequest } from "./settings-protocol.ts";

interface McpTool {
  name: string;
  title?: string;
  description?: string;
  annotations?: { readOnlyHint?: boolean };
}
interface Connection {
  state: string;
  error: string | undefined;
  tools: McpTool[];
  hasResources: boolean;
  getClient(): Promise<unknown>;
  close(): Promise<void>;
}
export interface McpRuntime {
  McpServerConnection: new (options: Record<string, unknown>) => Connection;
  McpOAuthCredentialStore: new () => unknown;
  McpServerLog: new (path: string) => unknown;
  createDefaultTransport: unknown;
}
export interface McpTestSdk {
  VERSION: string;
  getPackageDir(): string;
  getAgentDir(): string;
  ModelRuntime: { create(options: { authPath: string; modelsPath: string; refreshOnCreate: boolean }): Promise<{ getAuth(provider: string): Promise<{ auth: { apiKey?: string } } | undefined> }> };
}

const MAX_TIMEOUT_MS = 120_000;
const MAX_DESCRIPTION = 300;

function testRequest(params: unknown): McpTestRequest {
  const { name, config, cwd, timeoutMs } = (params ?? {}) as Partial<Record<keyof McpTestRequest, unknown>>;
  const valid =
    typeof name === "string" && name.length > 0 && name.length <= 200 &&
    typeof config === "object" && config !== null && !Array.isArray(config) &&
    typeof cwd === "string" && isAbsolute(cwd) &&
    typeof timeoutMs === "number" && timeoutMs > 0 && timeoutMs <= MAX_TIMEOUT_MS;
  if (!valid) throw new BridgeError("bad_request", "Invalid MCP test request.");
  return { name, config: config as Record<string, unknown>, cwd, timeoutMs };
}

async function loadRuntime(sdk: McpTestSdk): Promise<McpRuntime> {
  try {
    return (await import(pathToFileURL(join(sdk.getPackageDir(), "dist", "extensions", "mcp", "runtime.js")).href)) as McpRuntime;
  } catch {
    throw new BridgeError("failed", `Pi2Web cannot load pi ${sdk.VERSION}'s MCP runtime.`);
  }
}

/** The first line of a tool's description (or its title), shortened. */
function summary(tool: McpTool): string | undefined {
  const line = (tool.description ?? tool.title ?? "").split("\n").find((l) => l.trim())?.trim();
  if (!line) return undefined;
  return line.length > MAX_DESCRIPTION ? `${line.slice(0, MAX_DESCRIPTION - 1)}…` : line;
}

export async function testMcpServer(params: unknown, load: () => Promise<McpTestSdk> = () => importPiSdk<McpTestSdk>(), runtimeOf: (sdk: McpTestSdk) => Promise<McpRuntime> = loadRuntime): Promise<McpTestAnswer> {
  const request = testRequest(params);
  const sdk = await load();
  const runtime = await runtimeOf(sdk);
  const agentDir = sdk.getAgentDir();
  let models: ReturnType<McpTestSdk["ModelRuntime"]["create"]> | undefined;
  // As `pi mcp list`: a server with `auth.provider` gets that provider's current token.
  const providerToken = async (provider: string) => {
    models ??= sdk.ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"), refreshOnCreate: false });
    return (await (await models).getAuth(provider).catch(() => undefined))?.auth.apiKey;
  };
  const connection = new runtime.McpServerConnection({
    entry: { name: request.name, config: { ...request.config, enabled: true }, source: "Pi2Web test" },
    cwd: request.cwd,
    createTransport: runtime.createDefaultTransport,
    credentials: new runtime.McpOAuthCredentialStore(),
    providerToken,
    onTools: () => undefined,
    log: new runtime.McpServerLog(join(agentDir, "mcp.log")),
  });
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  try {
    await Promise.race([
      connection.getClient().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve();
        }, request.timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  const answer: McpTestAnswer = {
    state: timedOut ? "failed" : connection.state === "connected" || connection.state === "needs-auth" ? connection.state : "failed",
    ...(timedOut ? { timedOut: true } : connection.state !== "connected" && connection.error ? { error: connection.error } : {}),
    tools: connection.tools.map((tool) => ({ name: tool.name, readOnly: tool.annotations?.readOnlyHint === true, ...(summary(tool) ? { description: summary(tool) } : {}) })),
    ...(connection.hasResources ? { resources: true } : {}),
  };
  await connection.close().catch(() => undefined);
  return answer;
}
