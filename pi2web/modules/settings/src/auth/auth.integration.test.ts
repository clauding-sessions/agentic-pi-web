// Provider sign-in against the real system pi (T6.2): the list from the
// bridge, an API key typed into `pi auth login --api-key` through `script`'s
// pseudo-terminal and removed again with `pi auth logout`, and an account
// sign-in up to pi's paste question. No network: the code exchange fails.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BridgeHub } from "@pi2web/server";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { createSettingsModule } from "../index.ts";

async function setup(t: { after(fn: () => unknown): void }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-auth-")));
  const agentDir = join(home, "agent");
  mkdirSync(agentDir, { recursive: true });
  const hub = await BridgeHub.start({ warn: () => {} });
  // After the app's processes (registered later, run first).
  t.after(() => {
    hub.close();
    rmSync(home, { recursive: true, force: true });
  });
  const { call } = realPiTestApp(t, [createSettingsModule()], home, agentDir, hub);
  const json = async (res: Response | Promise<Response>) => {
    const r = await res;
    return { status: r.status, body: (await r.json()) as any };
  };
  return { agentDir, call, json };
}

test("real pi: providers listed; an API key saved through pi's terminal, then removed", { skip, timeout: 120_000 }, async (t) => {
  const { agentDir, call, json } = await setup(t);
  const listed = await json(call("/api/auth/providers"));
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.ok(listed.body.oauthProviders.some((p: any) => p.id === "anthropic"));
  assert.ok(listed.body.apiKeyProviders.some((p: any) => p.id === "openai"));
  assert.equal(listed.body.apiKeyProviders.some((p: any) => p.id === "llama.cpp"), false, "set up in pi's terminal");
  assert.equal(listed.body.providerNames.openai, "OpenAI");

  const saved = await json(call("/api/auth/api-key/openai", { apiKey: "sk-test-p2w-123" }));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"));
  assert.deepEqual(auth.openai, { type: "api_key", key: "sk-test-p2w-123" });
  const after = await json(call("/api/auth/providers"));
  const openai = after.body.apiKeyProviders.find((p: any) => p.id === "openai");
  assert.equal(openai.configured, true, "the control process started again");

  assert.equal((await call("/api/auth/logout/openai", {})).status, 409, "signed in with a key, not an account");
  const removed = await json(call("/api/auth/api-key/openai", undefined, "DELETE"));
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const left = existsSync(join(agentDir, "auth.json")) ? JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8")) : {};
  assert.equal(left.openai, undefined);
});

test("real pi: an account sign-in streams pi's URL and paste question; the pasted code reaches pi", { skip, timeout: 120_000 }, async (t) => {
  const { call } = await setup(t);
  const response = await call("/api/auth/login/anthropic");
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const seen: any[] = [];
  let buffer = "";
  for (let ended = false; !ended; ) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
      const data = buffer.slice(0, end).split("\n").find((line) => line.startsWith("data:"));
      buffer = buffer.slice(end + 2);
      if (!data) continue;
      const event = JSON.parse(data.slice(5));
      seen.push(event);
      if (event.type === "auth") {
        assert.match(event.url, /^https:\/\/claude\.ai\/oauth\/authorize\?/);
        const answered = await call("/api/auth/login/anthropic", { token: event.token, code: "not-a-real-code#state" });
        assert.equal(answered.status, 200);
      }
      if (["success", "error", "cancelled"].includes(event.type)) ended = true;
    }
  }
  await reader.cancel().catch(() => {});
  assert.equal(seen[0].type, "auth", JSON.stringify(seen));
  // Offline the exchange cannot succeed; any reason pi gives ends the stream.
  assert.equal(seen.at(-1).type, "error", JSON.stringify(seen));
});
