// The MCP test request (mcp-test.ts) on a stand-in for pi's MCP runtime: the
// checks, the one entry connected (switched on), what pi's connection
// recorded, a deadline. The real pi connects in modules/settings/src/mcp.integration.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { testMcpServer, type McpRuntime, type McpTestSdk } from "./mcp-test.ts";

const sdk = async (): Promise<McpTestSdk> => ({
  VERSION: "1.8.0",
  getPackageDir: () => "/pi",
  getAgentDir: () => "/agent",
  ModelRuntime: { create: async () => ({ getAuth: async () => undefined }) },
});

function runtime(connect: (options: Record<string, unknown>) => Promise<{ state: string; error?: string; tools?: unknown[]; hasResources?: boolean }>, seen: { options?: Record<string, unknown>; closed?: boolean }) {
  return async (): Promise<McpRuntime> => ({
    McpServerConnection: class {
      state = "connecting";
      error: string | undefined;
      tools: never[] = [];
      hasResources = false;
      readonly #options: Record<string, unknown>;
      constructor(options: Record<string, unknown>) {
        this.#options = options;
        seen.options = options;
      }
      async getClient() {
        Object.assign(this, await connect(this.#options));
        if (this.state !== "connected") throw new Error(this.error);
      }
      async close() {
        seen.closed = true;
      }
    },
    McpOAuthCredentialStore: class { readonly store = true; },
    McpServerLog: class { readonly log = true; },
    createDefaultTransport: () => undefined,
  });
}

const request = { name: "echo", config: { command: "node", enabled: false }, cwd: "/project", timeoutMs: 1_000 };

test("a bad request is refused before pi is asked", async () => {
  for (const params of [undefined, { ...request, name: "" }, { ...request, cwd: "rel" }, { ...request, config: [] }, { ...request, timeoutMs: 10 ** 9 }]) {
    await assert.rejects(testMcpServer(params, () => assert.fail("pi was asked")), /Invalid MCP test request/);
  }
});

test("the entry connects switched on, in its folder; tools carry their description and read-only hint", async () => {
  const seen: { options?: Record<string, unknown>; closed?: boolean } = {};
  const answer = await testMcpServer(request, sdk, runtime(async () => ({
    state: "connected",
    tools: [{ name: "echo", description: "Echo the text\nMore lines", annotations: { readOnlyHint: true } }, { name: "write", title: "Write it" }],
    hasResources: true,
  }), seen));
  assert.deepEqual(answer, { state: "connected", tools: [{ name: "echo", readOnly: true, description: "Echo the text" }, { name: "write", readOnly: false, description: "Write it" }], resources: true });
  assert.deepEqual([seen.options?.cwd, (seen.options?.entry as { config: unknown }).config], ["/project", { command: "node", enabled: true }]);
  assert.equal(seen.closed, true);
});

test("pi's state and error come back; a server that does not answer in time is stopped", async () => {
  const seen = {};
  assert.deepEqual(await testMcpServer(request, sdk, runtime(async () => ({ state: "needs-auth", error: "Sign in" }), seen)), { state: "needs-auth", error: "Sign in", tools: [] });
  assert.deepEqual(await testMcpServer(request, sdk, runtime(async () => ({ state: "failed", error: "spawn ENOENT\nstderr" }), seen)), { state: "failed", error: "spawn ENOENT\nstderr", tools: [] });
  const slow = await testMcpServer({ ...request, timeoutMs: 20 }, sdk, runtime(() => new Promise(() => undefined), seen));
  assert.deepEqual(slow, { state: "failed", timedOut: true, tools: [] });
});
