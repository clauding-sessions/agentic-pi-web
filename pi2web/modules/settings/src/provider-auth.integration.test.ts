// T6.2 acceptance against the real system pi with the bridge: the provider
// list from pi's runtime, an API-key login, and an account sign-in (OAuth) of
// a provider an extension registers, each stored in pi's auth.json and seen
// by pi afterwards.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { BridgeHub } from "@pi2web/server";
import { realPiTestApp, skipWithoutPi as skip, type Call } from "@pi2web/server/testing";
import { createSettingsModule } from "./index.ts";

let llm: MockLlm;
let home: string;
let hub: BridgeHub;

// A provider with an account sign-in: the browser step, then the pasted code.
const OAUTH_EXTENSION = `
export default function (pi) {
  pi.registerProvider("p2w-oauth", {
    baseUrl: "http://127.0.0.1:9/v1",
    api: "openai-completions",
    models: [{ id: "m", name: "M", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 }],
    oauth: {
      name: "P2W Test Account",
      async login(cb) {
        cb.onAuth({ url: "https://login.example.test/authorize?client=p2w", instructions: "Paste the code" });
        const code = await cb.onManualCodeInput();
        cb.onProgress?.("Checking the code");
        if (code !== "good-code") throw new Error("The code was not accepted");
        return { access: "access-" + code, refresh: "refresh-1", expires: Date.now() + 3600000 };
      },
      async refreshToken(credentials) { return credentials; },
      getApiKey(credentials) { return credentials.access; },
    },
  });
}
`;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["OK"] });
  home = mkdtempSync(join(tmpdir(), "p2w-provider-auth-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
  mkdirSync(join(home, "agent", "extensions"), { recursive: true });
  writeFileSync(join(home, "agent", "extensions", "oauth-test.js"), OAUTH_EXTENSION);
  hub = await BridgeHub.start({ warn() {} });
});
after(async () => {
  if (skip) return;
  await hub.close();
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const authJson = () => JSON.parse(readFileSync(join(home, "agent", "auth.json"), "utf8")) as Record<string, any>;

/** A page's sign-in stream: its events, read in the background, and a way to wait for one. */
async function signIn(call: Call, provider: string) {
  const res = await call(`/api/auth/login/${provider}`);
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const events: any[] = [];
  let buffer = "";
  const decoder = new TextDecoder();
  const done = (async () => {
    for (;;) {
      const { value, done: end } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (end) return;
      buffer += decoder.decode(value, { stream: true });
      for (let i = buffer.indexOf("\n\n"); i !== -1; i = buffer.indexOf("\n\n")) {
        const data = /^data: (.*)$/m.exec(buffer.slice(0, i))?.[1];
        buffer = buffer.slice(i + 2);
        if (data) events.push(JSON.parse(data));
      }
    }
  })();
  const until = async (type: string) => {
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 25))) {
      const found = events.find((e) => e.type === type);
      if (found) return found;
    }
    assert.fail(`no ${type}; got ${events.map((e) => e.type).join(", ")}`);
  };
  return { events, until, done, cancel: () => reader.cancel() };
}

test("real pi: the provider list comes from pi's runtime, with names, methods and status", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, join(home, "agent"), hub);
  const list = (await (await call("/api/auth/providers")).json()) as any;
  assert.equal(list.providerNames.deepseek, "DeepSeek");
  assert.equal(list.providerNames["p2w-oauth"], "P2W Test Account", "pi's display name");
  const oauth = list.oauthProviders.find((p: any) => p.id === "p2w-oauth");
  assert.deepEqual(oauth, { id: "p2w-oauth", name: "P2W Test Account", usesCallbackServer: false, loggedIn: false, supportsApiKey: false });
  assert.ok(list.oauthProviders.some((p: any) => p.id === "anthropic" && p.supportsApiKey));
  const deepseek = list.apiKeyProviders.find((p: any) => p.id === "deepseek");
  assert.equal(deepseek.configured, false);
  assert.equal(deepseek.displayName, "DeepSeek");
  // models.json's own provider is listed by the Models panel itself, not here.
  assert.equal(list.apiKeyProviders.some((p: any) => p.id === "mock"), false);
});

test("real pi: an API key is stored in auth.json through the provider's own login, and removed", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, join(home, "agent"), hub);
  const saved = await call("/api/auth/api-key/deepseek", { apiKey: " sk-p2w-test " });
  assert.deepEqual(await saved.json(), { success: true });
  assert.deepEqual(authJson().deepseek, { type: "api_key", key: "sk-p2w-test" });
  assert.equal(statSync(join(home, "agent", "auth.json")).mode & 0o777, 0o600);
  const list = (await (await call("/api/auth/providers")).json()) as any;
  const deepseek = list.apiKeyProviders.find((p: any) => p.id === "deepseek");
  assert.equal(deepseek.configured, true, "pi sees the stored key");
  assert.equal(deepseek.source, "stored");

  assert.equal((await call("/api/auth/api-key/deepseek", { apiKey: "  " })).status, 400);
  assert.equal((await call("/api/auth/api-key/__proto__", { apiKey: "x" })).status, 400);
  assert.equal((await call("/api/auth/api-key/deepseek", undefined, "DELETE")).status, 200);
  assert.equal(authJson().deepseek, undefined);
});

test("real pi: an account sign-in streams the browser step, takes the pasted code, and stores the token", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, join(home, "agent"), hub);
  const page = await signIn(call, "p2w-oauth");
  const auth = await page.until("auth");
  assert.equal(auth.url, "https://login.example.test/authorize?client=p2w");
  assert.equal(auth.instructions, "Paste the code");
  assert.match(auth.token, /^p2w-oauth-[0-9a-f-]{36}$/);
  // A token answers only its own provider, once.
  assert.equal((await call("/api/auth/login/deepseek", { token: auth.token, code: "good-code" })).status, 400);
  assert.deepEqual(await (await call("/api/auth/login/p2w-oauth", { token: auth.token, code: "good-code" })).json(), { ok: true, provider: "p2w-oauth" });
  assert.equal((await call("/api/auth/login/p2w-oauth", { token: auth.token, code: "again" })).status, 404);
  await page.until("success");
  await page.done;
  assert.ok(page.events.some((e) => e.type === "progress" && e.message === "Checking the code"));
  assert.equal(authJson()["p2w-oauth"].type, "oauth");
  assert.equal(authJson()["p2w-oauth"].access, "access-good-code");

  const list = (await (await call("/api/auth/providers")).json()) as any;
  assert.equal(list.oauthProviders.find((p: any) => p.id === "p2w-oauth").loggedIn, true);
  assert.equal((await call("/api/auth/api-key/p2w-oauth", undefined, "DELETE")).status, 409, "an OAuth credential is not removed as a key");
  assert.deepEqual(await (await call("/api/auth/logout/p2w-oauth", {})).json(), { ok: true });
  assert.equal(authJson()["p2w-oauth"], undefined);
  assert.equal((await call("/api/auth/logout/deepseek", {})).status, 400, "deepseek has no account sign-in");
});

test("real pi: a failed sign-in reports pi's reason; leaving the page cancels it", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, join(home, "agent"), hub);
  const wrong = await signIn(call, "p2w-oauth");
  const auth = await wrong.until("auth");
  await call("/api/auth/login/p2w-oauth", { token: auth.token, code: "bad-code" });
  const error = await wrong.until("error");
  assert.equal(error.message, "The code was not accepted");
  await wrong.done;
  assert.equal(authJson()["p2w-oauth"], undefined);

  const left = await signIn(call, "p2w-oauth");
  const pending = await left.until("auth");
  await left.cancel();
  // The token dies with the page; a new sign-in still works.
  for (const deadline = Date.now() + 5_000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 25))) {
    if ((await call("/api/auth/login/p2w-oauth", { token: pending.token, code: "good-code" })).status === 404) break;
  }
  assert.equal((await call("/api/auth/login/p2w-oauth", { token: pending.token, code: "good-code" })).status, 404);
  const again = await signIn(call, "p2w-oauth");
  await again.until("auth");
  await again.cancel();
});

test("real pi: usage is asked only for providers with an adapter, and only with a key", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, join(home, "agent"), hub);
  assert.equal((await call("/api/provider-usage/query", { providerId: "anthropic" })).status, 400);
  const result = (await (await call("/api/provider-usage/query", { providerId: "deepseek" })).json()) as any;
  assert.deepEqual(result, { providerId: "deepseek", status: "auth-unavailable", message: "Connect this provider before querying usage." });
});

test("real pi: a stored key that does not resolve is listed as such until it is removed", { skip, timeout: 60_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [createSettingsModule()], home, join(home, "agent"), hub);
  const deepseek = async () => ((await (await call("/api/auth/providers")).json()) as any).apiKeyProviders.find((p: any) => p.id === "deepseek");
  writeFileSync(join(home, "agent", "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "!false" } }));
  const unresolved = await deepseek();
  assert.equal(unresolved.configured, false);
  assert.equal(unresolved.unresolved, true);
  assert.equal((await call("/api/auth/api-key/deepseek", undefined, "DELETE")).status, 200);
  assert.deepEqual(authJson(), {});
  assert.equal((await deepseek()).unresolved, undefined);

  writeFileSync(join(home, "agent", "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "!echo sk-p2w-test" } }));
  // Written behind Pi2Web's back: pi's status reads it when its control process starts again.
  await processes.close("control");
  const resolved = await deepseek();
  assert.equal(resolved.configured, true);
  assert.equal(resolved.unresolved, undefined);
  await call("/api/auth/api-key/deepseek", undefined, "DELETE");
});
