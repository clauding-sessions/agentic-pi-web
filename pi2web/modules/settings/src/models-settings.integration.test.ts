// Settings › Models against the real system pi with a mock model: the model
// test and the key discovery uses run through pi in a private agent dir, a
// saved models.json reaches pi's model list, and the switches change what
// pi's model selector offers.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { chatModule } from "@pi2web/module-chat";
import { createSettingsModule } from "./index.ts";

let llm: MockLlm;
let home: string;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["OK"] });
  home = mkdtempSync(join(tmpdir(), "p2w-models-settings-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const probes = () => readdirSync(tmpdir()).filter((n) => n.startsWith("p2w-probe-"));

test("real pi: the model test asks the draft's model through pi; no private folder stays behind", { skip, timeout: 60_000 }, async (t) => {
  const before = probes().length;
  const { call } = realPiTestApp(t, [createSettingsModule()], home, join(home, "agent"));
  const draft = { baseUrl: llm.baseUrl, api: "openai-completions", apiKey: "draft-key" };
  const ok = (await (await call("/api/models-config/test", { providerName: "draft", provider: draft, model: { id: "d-1" } })).json()) as any;
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.responseText, "OK");
  assert.equal(ok.status, 200, "pi's after_provider_response gives the status");
  assert.equal((llm.requests.at(-1) as any).model, "d-1");
  const keyless = (await (await call("/api/models-config/test", { providerName: "draft", provider: { baseUrl: llm.baseUrl, api: "openai-completions" }, model: { id: "d-1" } })).json()) as any;
  assert.equal(keyless.ok, false);
  assert.match(keyless.error, /No API key found for draft/);
  assert.equal(probes().length, before);
});

test("real pi: discovery sends the key pi resolves for the draft", { skip, timeout: 60_000 }, async (t) => {
  let authorization: string | null = null;
  const fetchList = (async (_url: string | URL, init?: RequestInit) => {
    authorization = new Headers(init?.headers).get("authorization");
    return new Response(JSON.stringify({ data: [{ id: "up-1" }] }));
  }) as typeof fetch;
  const { call } = realPiTestApp(t, [createSettingsModule({ fetch: fetchList })], home, join(home, "agent"));
  const res = await call("/api/models-config/discover", { providerName: "relay", provider: { baseUrl: "https://relay.test/v1", apiKey: "literal-key" } });
  assert.equal(res.status, 200);
  assert.equal(authorization, "Bearer literal-key");
});

test("real pi: a saved models.json reaches pi's models; a switch narrows the selector", { skip, timeout: 60_000 }, async (t) => {
  const agentDir = join(home, "agent");
  const { call } = realPiTestApp(t, [createSettingsModule(), chatModule], home, agentDir);
  const models = JSON.parse(readFileSync(join(agentDir, "models.json"), "utf8"));
  models.providers.extra = { name: "Extra Corp", baseUrl: llm.baseUrl, api: "openai-completions", apiKey: "k", models: [{ id: "x-1" }] };
  assert.equal((await call("/api/models-config", models, "PUT")).status, 200);
  const view = (await (await call("/api/models/enabled")).json()) as any;
  assert.deepEqual(view.providers.map((p: any) => [p.id, p.name]), [["extra", "Extra Corp"], ["mock", "mock"]]);
  const edit = await call("/api/models/enabled", { op: "provider", provider: "mock", enabled: false }, "PUT");
  assert.equal(edit.status, 200);
  assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")).enabledModels, ["extra/*"]);
  const selector = (await (await call("/api/models")).json()) as any;
  assert.deepEqual(selector.modelList.map((m: any) => [m.provider, m.id, m.providerName]), [["extra", "x-1", "Extra Corp"]]);
});

test("real pi: an open session sees a saved models.json at once; a catalog refresh runs in pi", { skip, timeout: 90_000 }, async (t) => {
  const agentDir = join(home, "agent");
  writeFileSync(join(agentDir, "settings.json"), "{}");
  const { call } = realPiTestApp(t, [createSettingsModule(), chatModule], home, agentDir);
  const created = (await (await call("/api/agent/new", { cwd: home, type: "ensure_session" })).json()) as any;
  assert.ok(created.sessionId);
  const list = async () => ((await (await call(`/api/models?cwd=${encodeURIComponent(home)}`)).json()) as any).modelList.map((m: any) => `${m.provider}/${m.id} ${m.providerName}`);
  assert.ok(!(await list()).some((m: string) => m.startsWith("later/")));
  const models = JSON.parse(readFileSync(join(agentDir, "models.json"), "utf8"));
  models.providers.later = { name: "Later Inc", baseUrl: llm.baseUrl, api: "openai-completions", apiKey: "k", models: [{ id: "l-1" }] };
  assert.equal((await call("/api/models-config", models, "PUT")).status, 200);
  const after = await list();
  assert.ok(after.includes("later/l-1 Later Inc"), `the open session's pi lists the new provider, with pi's display name: ${after.join(", ")}`);
  const refresh = (await (await call("/api/models/refresh", { provider: "mock" })).json()) as any;
  assert.equal(refresh.completed, true, JSON.stringify(refresh));
  assert.equal((await call("/api/models/refresh", { provider: "--all" })).status, 400);
});
