/* eslint-disable @typescript-eslint/no-explicit-any -- the test reads the registry and run data by path */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createWorkflowService, type WorkflowHost } from "@pi2web/workflows";
import { bundledPlugins } from "./plugin-discovery.ts";

// P7: the bundled connectors load through the plugin loader like any package, register their node
// and credential types, and an HTTP Request with a credential runs in the real engine.
const root = mkdtempSync(join(tmpdir(), "p2w-bundled-plugins-"));
const host: WorkflowHost = { assertCwdAllowed: async () => {}, discoverPlugins: async () => bundledPlugins() };
const service = createWorkflowService({ agentDir: root, host, startTriggers: false });
test.after(async () => {
  await service.close();
  rmSync(root, { recursive: true, force: true });
});

test("the bundled plugins load with their node and credential types", async () => {
  const loaded = await service.syncPlugins();
  assert.deepEqual(loaded.map((plugin) => plugin.name).sort(), ["pi-workflow-email", "pi-workflow-github", "pi-workflow-http", "pi-workflow-telegram"]);
  for (const plugin of loaded) assert.deepEqual(plugin.errors, [], plugin.name);
  const types = service.registry.list().filter((entry) => entry.source === "plugin").map((entry) => entry.type).sort();
  assert.deepEqual(types, ["email.imapTrigger", "email.send", "github.github", "github.trigger", "http.request", "telegram.telegram", "telegram.trigger"]);
  const credentials = service.registry.credentialTypes().map((entry) => entry.name);
  for (const name of ["email.smtp", "email.imap", "github.api", "github.oauth2", "telegram.api"]) assert.ok(credentials.includes(name), name);
  const githubOAuth = service.registry.credentialType("github.oauth2");
  assert.equal(githubOAuth?.oauth2?.accessTokenUrl, "https://github.com/login/oauth/access_token");
  assert.deepEqual(githubOAuth?.internalFields, ["oauthTokenData"]);
  assert.deepEqual(service.registry.credentialType("telegram.api")?.secretFields, ["token"]);
  // A plugin credential can be stored like a built-in one.
  const stored = service.credentials.create({ name: "Bot", type: "telegram.api", data: { token: "123:ABC" } });
  assert.equal(service.credentials.masked(stored.id).data.token, "__secret__");
});

test("HTTP Request with a header credential: applied by Pi Web, masked in the run data", async (t) => {
  const server = http.createServer((request, response) => {
    response.writeHead(request.headers["x-api-key"] === "super-secret-key" ? 200 : 401, { "Content-Type": "application/json" });
    response.end(JSON.stringify([{ id: 1, echoedKey: request.headers["x-api-key"] }, { id: 2 }]));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  t.after(() => server.close());
  if (!service.registry.has("http.request")) await service.syncPlugins();
  const credential = service.credentials.create({ name: "API key", type: "httpHeaderAuth", data: { name: "X-Api-Key", value: "super-secret-key" } });
  const workflow = service.store.create({
    name: "HTTP",
    nodes: [
      { id: "s", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      {
        id: "h",
        name: "Call",
        type: "http.request",
        typeVersion: 1,
        position: [200, 0],
        parameters: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/items`, authentication: "httpHeaderAuth" },
        credentials: { httpHeaderAuth: { id: credential.id, name: credential.name } },
      },
    ],
    connections: { Start: { main: [[{ node: "Call", type: "main", index: 0 }]] } },
  } as any);
  const run = service.run({ workflow, mode: "manual", triggerNode: "Start" } as any);
  const summary = await run.done;
  assert.equal(summary.status, "success", summary.errorMessage);
  const data = service.executions.getData(run.executionId) as any;
  const items = data.runData.Call[0].data.main[0].map((item: any) => item.json);
  assert.deepEqual(items.map((item: any) => item.id), [1, 2], "one item per array element");
  assert.equal(items[0].echoedKey, "***", "the key never shows in run data");
});
