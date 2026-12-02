// The bridge's auth methods without pi: the extension runs in this process
// against a stand-in `modelRegistry`, connected to a real host.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import type { ModelRegistryLike } from "./auth.ts";
import bridge from "./extension.ts";
import { BridgeHost } from "./host.ts";
import type { BridgeLink } from "./link.ts";
import type { AuthEvent } from "./protocol.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;
type Interaction = { signal: AbortSignal; prompt(p: Record<string, unknown>): Promise<string>; notify(e: Record<string, unknown>): void };

let host: BridgeHost;

beforeEach(async () => {
  Reflect.deleteProperty(globalThis, Symbol.for("pi2web/bridge/v1"));
  host = await BridgeHost.start({ log: { warn() {} } });
});
afterEach(() => host.close());

const refreshed: unknown[] = [];

function registry(login: (interaction: Interaction, options?: { getDeviceId?: () => string }) => Promise<unknown>): ModelRegistryLike {
  return {
    getAll: () => [{ provider: "acme" }, { provider: "acme" }, { provider: "keyed" }],
    getModelsOfType: (type) => (type === "classifier" ? [{ provider: "judge" }] : []),
    getRegisteredProviderIds: () => ["ext-only", "gone"],
    getProvider: (id) =>
      ({
        acme: { id, name: "Acme", auth: { oauth: { name: "Acme Account", login }, apiKey: { name: "Acme key" } } },
        keyed: { id, name: "Keyed", getModels: () => [{ baseUrl: "https://api.keyed.test/v1" }], auth: { apiKey: { name: "Keyed key", login } } },
        judge: { id, name: "Judge", auth: { apiKey: {} } },
        "ext-only": { id, name: "Ext", auth: { oauth: { login } } },
      })[id],
    getProviderAuthStatus: (id) => (id === "keyed" ? { configured: true, source: "stored" } : { configured: false }),
    getProviderAuth: async (id) => (id === "keyed" ? { auth: { apiKey: "sk-1", headers: { "x-a": "b", "x-n": null } } } : undefined),
    refresh: async (options) => {
      refreshed.push(options);
      return { errors: new Map([["broken", new Error("cannot compose broken")]]) };
    },
  };
}

async function connect(reg: ModelRegistryLike): Promise<BridgeLink> {
  const launch = host.launch();
  Object.assign(process.env, launch.env);
  const handlers = new Map<string, Handler>();
  bridge({ on: (event: string, handler: Handler) => handlers.set(event, handler) } as never);
  const ctx = { sessionManager: { getSessionId: () => "control", getSessionFile: () => undefined }, getSystemPrompt: () => "", modelRegistry: reg };
  await handlers.get("session_start")?.({ reason: "startup" }, ctx);
  return launch.connected;
}

test("the provider list: every provider with models of any type or registered, no secret", async () => {
  const link = await connect(registry(async () => ({})));
  const { providers } = await link.request("auth_providers");
  assert.deepEqual(providers, [
    { id: "acme", name: "Acme", oauth: { name: "Acme Account" }, apiKeyLogin: false, status: { configured: false }, modelCount: 2 },
    { id: "keyed", name: "Keyed", apiKeyLogin: true, status: { configured: true, source: "stored" }, modelCount: 1 },
    { id: "judge", name: "Judge", apiKeyLogin: false, status: { configured: false }, modelCount: 0 },
    { id: "ext-only", name: "Ext", oauth: { name: "Ext" }, apiKeyLogin: false, status: { configured: false }, modelCount: 0 },
  ]);
});

test("a login asks the server, reports what Pi2Web shows, and returns pi's credential", async () => {
  const link = await connect(
    registry(async (interaction, options) => {
      interaction.notify({ type: "auth_url", url: "https://a.test/x", instructions: "Go", extra: "dropped" });
      interaction.notify({ type: "something_new", message: "dropped" });
      interaction.notify({ type: "info", message: "Hello", links: [{ url: "https://a.test" }] });
      const choice = await interaction.prompt({ type: "select", message: "Pick", options: [{ id: "a", label: "A" }] });
      const code = await interaction.prompt({ type: "manual_code", message: "Paste", placeholder: "http://x", signal: new AbortController().signal });
      return { type: "oauth", access: `${choice}-${code}-${options?.getDeviceId?.()}`, refresh: "r", expires: 1, accountId: "kept" };
    }),
  );
  const loginId = randomUUID();
  const seen: AuthEvent[] = [];
  link.onEvent((event) => event.name === "auth" && event.data.loginId === loginId && seen.push(event.data.event));
  const asked: unknown[] = [];
  link.handle("auth_prompt", ({ prompt }) => {
    asked.push(prompt);
    return { value: prompt.type === "select" ? "a" : "CODE" };
  });
  const deviceId = randomUUID();
  const result = await link.request("auth_login", { loginId, provider: "acme", type: "oauth", deviceId });
  assert.deepEqual(result, { credential: { type: "oauth", access: `a-CODE-${deviceId}`, refresh: "r", expires: 1, accountId: "kept" }, deviceIdUsed: true });
  assert.deepEqual(asked, [
    { type: "select", message: "Pick", options: [{ id: "a", label: "A" }] },
    { type: "manual_code", message: "Paste", placeholder: "http://x" },
  ]);
  assert.deepEqual(seen, [
    { type: "auth_url", url: "https://a.test/x", instructions: "Go" },
    { type: "info", message: "Hello" },
  ]);
});

test("a login without that method, a credential pi2web cannot store, a question it cannot show: errors", async () => {
  let result: unknown = { type: "oauth", access: 1 };
  const link = await connect(
    registry(async (interaction) => {
      if (result === "ask") await interaction.prompt({ type: "colour", message: "?" });
      return result;
    }),
  );
  link.handle("auth_prompt", () => ({ value: "x" }));
  const login = (provider: string, type: "oauth" | "api_key" = "oauth") => link.request("auth_login", { loginId: randomUUID(), provider, type });
  await assert.rejects(login("judge", "api_key"), /Judge does not support API key login/);
  await assert.rejects(login("keyed"), /Keyed does not support signing in/);
  await assert.rejects(login("nobody"), /Unknown provider: nobody/);
  await assert.rejects(login("acme"), /returned a credential Pi2Web cannot store/);
  result = "ask";
  await assert.rejects(login("acme"), /asked something Pi2Web cannot show/);
  result = { type: "api_key", key: "k" };
  assert.deepEqual(await login("keyed", "api_key"), { credential: { type: "api_key", key: "k" } });
});

test("a cancelled login ends with 'Login cancelled', even while pi's code waits", async () => {
  const link = await connect(registry(() => new Promise(() => {})));
  const loginId = randomUUID();
  const running = link.request("auth_login", { loginId, provider: "acme", type: "oauth" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(await link.request("auth_cancel", { loginId }), {});
  await assert.rejects(running, /^BridgeError: Login cancelled$/);
});

test("the resolved auth for a usage query, and the refresh after a credential changed", async () => {
  const link = await connect(registry(async () => ({})));
  assert.deepEqual(await link.request("provider_auth", { provider: "keyed" }), {
    baseUrl: "https://api.keyed.test/v1",
    auth: { apiKey: "sk-1", headers: { "x-a": "b", "x-n": null } },
  });
  assert.deepEqual(await link.request("provider_auth", { provider: "acme" }), {});
  await assert.rejects(link.request("provider_auth", { provider: "nobody" }), /Unknown provider/);
  assert.deepEqual(await link.request("auth_refresh", { provider: "keyed", allowNetwork: false }), {});
  assert.deepEqual(await link.request("auth_refresh", { provider: "broken", allowNetwork: true }), { error: "cannot compose broken" });
  assert.deepEqual(refreshed.slice(-2), [
    { providers: ["keyed"], allowNetwork: false },
    { providers: ["broken"], allowNetwork: true },
  ]);
});
