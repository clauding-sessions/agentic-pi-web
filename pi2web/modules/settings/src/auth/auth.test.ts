// The provider routes on the fake pi, which has no bridge: everything that
// needs pi says so; what is only auth.json works.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import { createSettingsModule } from "../index.ts";
import { NO_BRIDGE } from "./login.ts";

function setup(t: { after(fn: () => unknown): void }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-auth-routes-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const agentDir = join(base, "agent");
  mkdirSync(agentDir);
  const { call, processes } = fakePiTestApp([createSettingsModule()], { P2W_STATE_DIR: join(base, "state"), PI_CODING_AGENT_DIR: agentDir, HOME: base });
  t.after(() => processes.closeAll());
  const json = async (res: Response | Promise<Response>) => {
    const r = await res;
    return { status: r.status, body: (await r.json()) as any };
  };
  return { agentDir, call, json };
}

test("without the bridge: the list, a login and an API key say pi cannot be asked", async (t) => {
  const { call, json } = setup(t);
  assert.deepEqual(await json(call("/api/auth/providers")), { status: 503, body: { error: NO_BRIDGE } });
  assert.deepEqual(await json(call("/api/auth/api-key/deepseek", { apiKey: "k" })), { status: 503, body: { error: NO_BRIDGE } });
  const stream = await (await call("/api/auth/login/deepseek")).text();
  assert.match(stream, new RegExp(`data: ${JSON.stringify({ type: "error", message: NO_BRIDGE }).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.deepEqual((await json(call("/api/provider-usage/query", { providerId: "deepseek" }))).body, {
    providerId: "deepseek",
    status: "auth-unavailable",
    message: "Provider authentication is unavailable.",
  });
});

test("removing a credential needs only auth.json, and only of the type the page shows", async (t) => {
  const { agentDir, call, json } = setup(t);
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "k" }, anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 } }));
  assert.deepEqual(await json(call("/api/auth/logout/deepseek", {})), { status: 409, body: { error: "deepseek is authenticated with an API key, not an account sign-in" } });
  assert.deepEqual(await json(call("/api/auth/api-key/anthropic", undefined, "DELETE")), { status: 409, body: { error: "anthropic is authenticated with an account sign-in, not an API key" } });
  assert.deepEqual(await json(call("/api/auth/api-key/deepseek", undefined, "DELETE")), { status: 200, body: { success: true } });
  assert.deepEqual(await json(call("/api/auth/logout/anthropic", {})), { status: 200, body: { ok: true } });
  assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8")), {});
  assert.equal((await call("/api/auth/api-key/deepseek", undefined, "DELETE")).status, 200, "nothing to remove is fine");
});

test("requests are checked: provider ids, answers, usage providers, llama.cpp's router URL", async (t) => {
  const { call } = setup(t);
  assert.equal((await call("/api/auth/logout/__proto__", {})).status, 400);
  assert.equal((await call(`/api/auth/logout/${"x".repeat(201)}`, {})).status, 400);
  assert.equal((await call("/api/auth/login/deepseek", { token: "deepseek-nope", code: "1" })).status, 404);
  assert.equal((await call("/api/auth/login/deepseek", { token: "other-1", code: "1" })).status, 400);
  assert.equal((await call("/api/auth/login/deepseek", { token: "deepseek-1" })).status, 400);
  assert.equal((await call("/api/provider-usage/query", { providerId: "anthropic" })).status, 400);
  assert.equal((await call("/api/auth/api-key/llama.cpp", { apiKey: "", serverUrl: "file:///etc" })).status, 400);
  assert.equal((await call("/api/auth/api-key/deepseek", { apiKey: 5 })).status, 400);
});
