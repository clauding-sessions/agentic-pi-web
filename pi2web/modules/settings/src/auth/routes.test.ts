import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { AuthThrottle, Authenticator, createApp, loadConfig, type ProcessManager } from "@pi2web/server";
import type { AuthProviderInfo } from "@pi2web/bridge";
import { authRoutes } from "./routes.ts";

const FAKE = new URL("./testing/fake-login.ts", import.meta.url).pathname;
const log = { info() {}, warn() {}, error() {} };

const provider = (id: string, extra: Partial<AuthProviderInfo> = {}): AuthProviderInfo => ({
  id,
  name: `${id} name`,
  apiKeyLogin: false,
  status: { configured: false },
  modelCount: 1,
  extension: false,
  ...extra,
});

const PROVIDERS = [
  provider("keyprov", { apiKeyLogin: true }),
  provider("choice", { apiKeyLogin: true }),
  provider("more", { apiKeyLogin: true }),
  provider("oauthprov", { oauthName: "OAuth Provider", status: { configured: true, source: "stored" }, credentialType: "oauth" }),
  provider("hang", { oauthName: "Hang" }),
  provider("llama.cpp", { apiKeyLogin: true, oauthName: "Local", extension: true }),
];

function setup(t: { after(fn: () => unknown): void }, options: { bridge?: boolean; usage?: unknown } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "p2w-auth-routes-"));
  const answers = join(dir, "answers");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = { cli: [] as string[][], closed: [] as string[], usage: [] as unknown[] };
  const bridge = {
    connected: true,
    request: (method: string, params: unknown) => {
      if (method === "auth_providers") return Promise.resolve({ providers: PROVIDERS });
      calls.usage.push(params);
      return options.usage instanceof Error ? Promise.reject(options.usage) : Promise.resolve(options.usage);
    },
  };
  const processes = {
    control: () => Promise.resolve(options.bridge === false ? {} : { bridge }),
    close: (id: string) => {
      calls.closed.push(id);
      return Promise.resolve();
    },
    cli: (args: string[]) => {
      calls.cli.push(args);
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    },
    spawnTerminal: (args: string[], o: { cwd: string; env?: Record<string, string> }) =>
      spawn(process.execPath, [FAKE, ...args], { cwd: o.cwd, env: { ...o.env, FAKE_LOGIN_LOG: answers }, stdio: ["pipe", "pipe", "pipe"], detached: true }),
  } as unknown as ProcessManager;
  const ctx = { config: loadConfig({ HOME: "/home/u", P2W_AUTH: "none" }), auth: new Authenticator(undefined, randomBytes(32)), throttle: new AuthThrottle(), log, pi: { ok: true, path: "/usr/bin/pi", version: "1.7.0" } as const, processes, version: "test" };
  const server = createApp(ctx, [{ name: "auth", routes: (app, c) => authRoutes(app, c) }]);
  const call = (path: string, body?: unknown, method?: string) =>
    server.request(`http://127.0.0.1${path}`, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: { host: "127.0.0.1", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const logged = () => readFileSync(answers, "utf8").split("\n").slice(0, -1);
  return { call, calls, logged };
}

/** The SSE stream's events, answering each with `answer`, until it ends. */
async function events(response: Response, answer: (event: Record<string, unknown>) => Promise<void> | void = () => {}): Promise<Record<string, unknown>[]> {
  const seen: Record<string, unknown>[] = [];
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return seen;
    buffer += value;
    for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
      const data = buffer.slice(0, end).split("\n").find((line) => line.startsWith("data:"));
      buffer = buffer.slice(end + 2);
      if (!data) continue;
      const event = JSON.parse(data.slice(5)) as Record<string, unknown>;
      seen.push(event);
      await answer(event);
    }
  }
}

test("the provider lists leave out extension providers, which keep their names", async (t) => {
  const { call } = setup(t);
  const body = (await (await call("/api/auth/providers")).json()) as { oauthProviders: { id: string }[]; apiKeyProviders: { id: string }[]; providerNames: Record<string, string> };
  assert.deepEqual(body.oauthProviders.map((p) => p.id).sort(), ["hang", "oauthprov"]);
  assert.deepEqual(body.apiKeyProviders.map((p) => p.id).sort(), ["choice", "keyprov", "more"]);
  assert.equal(body.providerNames["llama.cpp"], "llama.cpp name");
});

test("without the bridge the list is unavailable", async (t) => {
  const { call } = setup(t, { bridge: false });
  assert.equal((await call("/api/auth/providers")).status, 503);
});

test("an API key goes to pi's question; a method choice picks the token; more questions are refused", async (t) => {
  const { call, calls, logged } = setup(t);
  assert.deepEqual(await (await call("/api/auth/api-key/keyprov", { apiKey: " sk-1 " })).json(), { success: true });
  assert.deepEqual(await (await call("/api/auth/api-key/choice", { apiKey: "tok-2" })).json(), { success: true });
  assert.deepEqual(logged(), ["sk-1", "1", "tok-2"]);
  assert.deepEqual(calls.closed, ["control", "control"], "lists see the new credentials");
  const more = await call("/api/auth/api-key/more", { apiKey: "k" });
  assert.equal(more.status, 400);
  assert.match(((await more.json()) as { error: string }).error, /more settings than a key/);
});

test("API keys: refusals before pi runs", async (t) => {
  const { call } = setup(t);
  assert.equal((await call("/api/auth/api-key/keyprov", { apiKey: "a\nb" })).status, 400);
  assert.equal((await call("/api/auth/api-key/keyprov", { apiKey: "  " })).status, 400);
  assert.equal((await call("/api/auth/api-key/-rf", { apiKey: "k" })).status, 400);
  assert.equal((await call("/api/auth/api-key/nope", { apiKey: "k" })).status, 404);
  assert.equal((await call("/api/auth/api-key/hang", { apiKey: "k" })).status, 400);
  assert.equal((await call("/api/auth/api-key/llama.cpp", { apiKey: "k" })).status, 409);
});

test("sign-out runs pi auth logout, for the credential's own kind", async (t) => {
  const { call, calls } = setup(t);
  assert.equal((await call("/api/auth/api-key/oauthprov", undefined, "DELETE")).status, 409);
  assert.equal((await call("/api/auth/logout/keyprov", {})).status, 400);
  assert.deepEqual(await (await call("/api/auth/logout/oauthprov", {})).json(), { ok: true });
  assert.deepEqual(await (await call("/api/auth/api-key/keyprov", undefined, "DELETE")).json(), { success: true });
  assert.deepEqual(calls.cli, [["auth", "logout", "oauthprov"], ["auth", "logout", "keyprov"]]);
});

test("an account sign-in streams the URL, takes the pasted code by token, and ends in success", async (t) => {
  const { call, calls, logged } = setup(t);
  // The fake's oauthprov is the only one that finishes; the listing above names it.
  const seen = await events(await call("/api/auth/login/oauthprov"), async (event) => {
    if (event.type !== "auth") return;
    const token = event.token as string;
    assert.equal((await call("/api/auth/login/hang", { token, code: "x" })).status, 400, "the token is the provider's");
    assert.equal((await call("/api/auth/login/oauthprov", { token: "oauthprov-guess", code: "x" })).status, 404);
    assert.equal((await call("/api/auth/login/oauthprov", { token, code: "a\x03" })).status, 400);
    assert.deepEqual(await (await call("/api/auth/login/oauthprov", { token, code: "good-code" })).json(), { ok: true, provider: "oauthprov" });
  });
  assert.deepEqual(seen.map((e) => e.type), ["auth", "success"]);
  assert.equal(seen[0]!.url, "https://auth.example.com/authorize?state=s1");
  assert.deepEqual(logged(), ["good-code"]);
  assert.deepEqual(calls.closed, ["control"]);
});

test("a sign-in for an unknown or extension provider ends with an error event", async (t) => {
  const { call } = setup(t);
  assert.deepEqual(await events(await call("/api/auth/login/keyprov")), [{ type: "error", message: "Unknown provider: keyprov" }]);
  const [ext] = await events(await call("/api/auth/login/llama.cpp"));
  assert.match(String(ext!.message), /extension/);
});

test("usage: unsupported ids refused; the bridge's answer normalized; failures said plainly", async (t) => {
  const ok = setup(t, { usage: { status: "auth-unavailable" } });
  assert.equal((await ok.call("/api/provider-usage/query", { providerId: "nope" })).status, 400);
  assert.deepEqual(await (await ok.call("/api/provider-usage/query", { providerId: "deepseek" })).json(), { providerId: "deepseek", status: "auth-unavailable", message: "Connect this provider before querying usage." });
  assert.deepEqual(ok.calls.usage, [{ providerId: "deepseek" }]);
  const broken = setup(t, { usage: new Error("ECONNRESET at 10.0.0.1") });
  assert.deepEqual(await (await broken.call("/api/provider-usage/query", { providerId: "deepseek" })).json(), { providerId: "deepseek", status: "query-failed", message: "The provider usage query failed." });
});
