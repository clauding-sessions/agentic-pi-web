// Settings › Providers against the real system pi: pi's own login code runs in
// the control process through the bridge, Pi2Web stores what it returns under
// pi's lock, and pi's provider list reflects it. The account sign-in is a
// provider an extension registers (pi's extension OAuth), so nothing leaves
// the machine.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { createSettingsModule } from "../index.ts";

let llm: MockLlm;
let home: string;
let agentDir: string;

const ACCOUNT_EXTENSION = (baseUrl: string) => `
export default function (pi) {
  pi.registerProvider("p2w-test", {
    name: "P2W Test",
    baseUrl: ${JSON.stringify(baseUrl)},
    api: "openai-completions",
    models: [{ id: "t-1", name: "T1", input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8000, maxTokens: 100 }],
    oauth: {
      name: "P2W Test Account",
      async login(callbacks) {
        const how = await callbacks.onSelect({ message: "How?", options: [{ id: "browser", label: "Browser" }, { id: "code", label: "Code" }] });
        callbacks.onAuth({ url: "https://auth.example.test/authorize?how=" + how, instructions: "Sign in" });
        const code = await callbacks.onManualCodeInput();
        callbacks.onProgress?.("Exchanging");
        return { access: "acc-" + how + "-" + code, refresh: "ref", expires: Date.now() + 3600000 };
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
  home = mkdtempSync(join(tmpdir(), "p2w-auth-"));
  agentDir = join(home, "agent");
  writeMockAgentDir(agentDir, llm.baseUrl);
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(join(agentDir, "extensions", "account.js"), ACCOUNT_EXTENSION(llm.baseUrl));
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const auth = () => JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8")) as Record<string, any>;

type Call = ReturnType<typeof realPiTestApp>["call"];

async function providers(call: Call): Promise<{ oauth: any[]; apiKey: any[]; names: Record<string, string> }> {
  const res = await call("/api/auth/providers");
  assert.equal(res.status, 200);
  const body = (await res.json()) as any;
  return { oauth: body.oauthProviders, apiKey: body.apiKeyProviders, names: body.providerNames };
}

/** The login's SSE events, as the page's EventSource gets them. */
async function login(call: Call, provider: string) {
  const res = await call(`/api/auth/login/${provider}`);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: any[] = [];
  let buffer = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      for (let end; (end = buffer.indexOf("\n\n")) !== -1; buffer = buffer.slice(end + 2)) {
        const data = /^data: (.*)$/m.exec(buffer.slice(0, end))?.[1];
        if (data) events.push(JSON.parse(data));
      }
    }
  })();
  const next = async (type: string) => {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const found = events.find((e) => e.type === type);
      if (found) {
        events.splice(events.indexOf(found), 1);
        return found;
      }
      if (Date.now() > deadline) assert.fail(`no ${type}; got ${JSON.stringify(events)}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  return { next, events, close: () => reader.cancel() };
}

test("real pi: an account sign-in runs pi's login, answers its questions, and is stored", { skip, timeout: 90_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, agentDir);
  const before = await providers(call);
  assert.deepEqual(before.oauth.find((p) => p.id === "p2w-test"), { id: "p2w-test", name: "P2W Test Account", usesCallbackServer: false, loggedIn: false, supportsApiKey: false });
  assert.equal(before.names["p2w-test"], "P2W Test");

  const flow = await login(call, "p2w-test");
  const select = await flow.next("select_request");
  assert.equal(select.message, "How?");
  assert.deepEqual(select.options.map((o: any) => o.id), ["browser", "code"]);
  const wrong = await call("/api/auth/login/anthropic", { token: select.token, code: "code" });
  assert.equal(wrong.status, 400, "a token answers only its provider");
  assert.equal((await call("/api/auth/login/p2w-test", { token: select.token, code: "code" })).status, 200);
  const link = await flow.next("auth");
  assert.equal(link.url, "https://auth.example.test/authorize?how=code");
  assert.equal(link.instructions, "Sign in");
  // The pasted code answers the same token the link came with.
  const manual = await flow.next("prompt_request");
  assert.equal(manual.token, link.token);
  assert.equal((await call("/api/auth/login/p2w-test", { token: link.token, code: "XYZ" })).status, 200);
  assert.equal((await call("/api/auth/login/p2w-test", { token: link.token, code: "again" })).status, 404, "a token works once");
  assert.equal((await flow.next("progress")).message, "Exchanging");
  await flow.next("success");

  assert.equal(auth()["p2w-test"].type, "oauth");
  assert.equal(auth()["p2w-test"].access, "acc-code-XYZ");
  assert.equal((await providers(call)).oauth.find((p) => p.id === "p2w-test").loggedIn, true);

  // An API-key removal does not remove a sign-in; the logout does.
  assert.equal((await call("/api/auth/api-key/p2w-test", undefined, "DELETE")).status, 409);
  assert.equal((await call("/api/auth/logout/p2w-test", {})).status, 200);
  assert.equal(auth()["p2w-test"], undefined);
  assert.equal((await providers(call)).oauth.find((p) => p.id === "p2w-test").loggedIn, false);
});

test("real pi: leaving a sign-in cancels it in pi; the next one starts afresh", { skip, timeout: 90_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, agentDir);
  const first = await login(call, "p2w-test");
  const select = await first.next("select_request");
  await first.close();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await call("/api/auth/login/p2w-test", { token: select.token, code: "code" })).status, 404, "its question is gone");

  // A second page's sign-in replaces one still running.
  const second = await login(call, "p2w-test");
  await second.next("select_request");
  const third = await login(call, "p2w-test");
  await second.next("cancelled");
  const pick = await third.next("select_request");
  await call("/api/auth/login/p2w-test", { token: pick.token, code: "browser" });
  const link = await third.next("auth");
  await call("/api/auth/login/p2w-test", { token: link.token, code: "1" });
  await third.next("success");
  assert.equal(auth()["p2w-test"].access, "acc-browser-1");
  await call("/api/auth/logout/p2w-test", {});
});

test("real pi: an API key goes through pi's own API-key login and shows as configured", { skip, timeout: 90_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, agentDir);
  assert.equal((await providers(call)).apiKey.find((p) => p.id === "deepseek").configured, false);
  assert.equal((await call("/api/auth/api-key/deepseek", { apiKey: "  " })).status, 400);
  const saved = await call("/api/auth/api-key/deepseek", { apiKey: " sk-p2w-test " });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.deepEqual(auth().deepseek, { type: "api_key", key: "sk-p2w-test" });
  const listed = (await providers(call)).apiKey.find((p) => p.id === "deepseek");
  assert.equal(listed.configured, true);
  assert.equal(listed.source, "stored");

  assert.equal((await call("/api/auth/logout/deepseek", {})).status, 409, "a logout does not remove an API key");
  assert.equal((await call("/api/auth/api-key/deepseek", undefined, "DELETE")).status, 200);
  assert.equal(auth().deepseek, undefined);
  assert.equal((await providers(call)).apiKey.find((p) => p.id === "deepseek").configured, false);
  assert.equal((await call("/api/auth/api-key/no-such-provider", { apiKey: "k" })).status, 400);
});

test("real pi: a stored key that does not resolve is listed as such until it is removed", { skip, timeout: 90_000 }, async (t) => {
  // pi reports a failing `!command` key as { configured: false, source: "stored" } (pi #12164).
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "!false" } }));
  const { call } = realPiTestApp(t, [createSettingsModule()], home, agentDir);
  const unresolved = (await providers(call)).apiKey.find((p) => p.id === "deepseek");
  assert.equal(unresolved.configured, false);
  assert.equal(unresolved.unresolved, true);
  assert.equal((await call("/api/auth/api-key/deepseek", undefined, "DELETE")).status, 200);
  const removed = (await providers(call)).apiKey.find((p) => p.id === "deepseek");
  assert.equal(removed.unresolved, undefined);
});

test("real pi: the usage query asks pi for the credential and only the official origin", { skip, timeout: 90_000 }, async (t) => {
  const asked: { url: string; authorization: string | null }[] = [];
  const fetchUsage = (async (url: string | URL, init?: RequestInit) => {
    asked.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization") });
    return new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: "USD", total_balance: "4.20" }] }));
  }) as typeof fetch;
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "sk-usage" } }));
  const { call } = realPiTestApp(t, [createSettingsModule({ fetch: fetchUsage })], home, agentDir);
  const usage = (await (await call("/api/provider-usage/query", { providerId: "deepseek" })).json()) as any;
  assert.equal(usage.status, "ready", JSON.stringify(usage));
  assert.deepEqual(asked, [{ url: "https://api.deepseek.com/user/balance", authorization: "Bearer sk-usage" }]);
  assert.equal((await call("/api/provider-usage/query", { providerId: "anthropic" })).status, 400);
  writeFileSync(join(agentDir, "auth.json"), "{}");
});
