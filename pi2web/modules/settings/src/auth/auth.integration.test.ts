// Settings › Models' provider logins against the real system pi (skipped
// without it): the lists come from pi's registry through the bridge, an API
// key goes through `pi auth login --api-key` in a terminal into pi's
// auth.json, an account sign-in shows pi's URL and takes the pasted answer.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { createSettingsModule } from "../index.ts";

let llm: MockLlm;
let home: string;
const agentDir = () => join(home, "agent");

before(async () => {
  if (skip) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-auth-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const authJson = () => (existsSync(join(agentDir(), "auth.json")) ? JSON.parse(readFileSync(join(agentDir(), "auth.json"), "utf8")) : {});

/** An SSE response read event by event; `until` stops at the first event it accepts. */
function events(res: Response) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const seen: any[] = [];
  let text = "";
  return {
    seen,
    async until(accept: (event: any) => boolean): Promise<any> {
      for (;;) {
        let end: number;
        while ((end = text.indexOf("\n\n")) !== -1) {
          const data = text.slice(0, end).split("\n").find((line) => line.startsWith("data: "));
          text = text.slice(end + 2);
          if (!data) continue;
          const event = JSON.parse(data.slice(6));
          seen.push(event);
          if (accept(event)) return event;
        }
        const { value, done } = await reader.read();
        if (done) return undefined;
        text += decoder.decode(value, { stream: true });
      }
    },
    close: () => reader.cancel(),
  };
}

test("real pi: the provider lists name pi's providers with their login methods", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, agentDir());
  const lists = (await (await call("/api/auth/providers")).json()) as any;
  const anthropic = lists.oauthProviders.find((p: any) => p.id === "anthropic");
  assert.deepEqual(anthropic, { id: "anthropic", name: "Anthropic (Claude Pro/Max)", usesCallbackServer: false, loggedIn: false, supportsApiKey: true });
  const openai = lists.apiKeyProviders.find((p: any) => p.id === "openai");
  assert.equal(openai.configured, false);
  assert.equal(lists.providerNames.mock, "mock");
  // models.json providers are listed by the models.json editor, not here.
  assert.equal(lists.apiKeyProviders.some((p: any) => p.id === "mock"), false);
});

test("real pi: an API key is saved by pi, listed as configured, and removed again", { skip, timeout: 90_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, agentDir());
  const saved = await call("/api/auth/api-key/openai", { apiKey: "sk-test-p2w" });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.deepEqual(authJson().openai, { type: "api_key", key: "sk-test-p2w" });
  const lists = (await (await call("/api/auth/providers")).json()) as any;
  assert.equal(lists.apiKeyProviders.find((p: any) => p.id === "openai").configured, true);
  // An API key is not an account login.
  assert.equal((await call("/api/auth/logout/openai", {})).status, 409);
  assert.equal((await call("/api/auth/api-key/openai", undefined, "DELETE")).status, 200);
  assert.equal(authJson().openai, undefined);
  assert.equal(((await (await call("/api/auth/providers")).json()) as any).apiKeyProviders.find((p: any) => p.id === "openai").configured, false);
});

test("real pi: a key pi refuses, and an unknown provider, are reported", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, agentDir());
  const unknown = await call("/api/auth/api-key/no-such-provider", { apiKey: "k" });
  assert.equal(unknown.status, 400);
  assert.match(((await unknown.json()) as any).error, /Unknown provider/);
  assert.equal((await call("/api/auth/api-key/-rf", { apiKey: "k" })).status, 400);
  assert.equal((await call("/api/auth/api-key/openai", { apiKey: "  " })).status, 400);
});

test("real pi: an account sign-in shows pi's URL and takes only an answer to its question", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, agentDir());
  const page = events(await call("/api/auth/login/anthropic"));
  const auth = await page.until((event) => event.type === "auth" || event.type === "error");
  assert.equal(auth.type, "auth", JSON.stringify(page.seen));
  assert.match(auth.url, /^https:\/\/claude\.ai\/oauth\/authorize\?/);
  assert.match(auth.instructions, /paste the final redirect URL/);
  assert.match(auth.token, /^anthropic-[0-9a-f-]{36}$/);
  assert.equal((await call("/api/auth/login/openai", { token: auth.token, code: "x" })).status, 400, "a token for another provider");
  assert.equal((await call("/api/auth/login/anthropic", { token: auth.token, code: "a\nb" })).status, 400, "one line only");
  assert.equal((await call("/api/auth/login/anthropic", { token: "anthropic-0", code: "x" })).status, 404);
  // pi checks the pasted address itself and says what is wrong with it.
  assert.equal((await call("/api/auth/login/anthropic", { token: auth.token, code: "http://localhost:53692/callback?code=c&state=wrong" })).status, 200);
  const end = await page.until((event) => ["success", "error", "cancelled"].includes(event.type));
  assert.equal(end.type, "error", JSON.stringify(page.seen));
  assert.match(end.message, /state|Failed/i);

  // The page went away: the login is cancelled and its token gone.
  const left = events(await call("/api/auth/login/anthropic"));
  const second = await left.until((event) => event.type === "auth");
  await left.close();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await call("/api/auth/login/anthropic", { token: second.token, code: "x" })).status, 404);
});

test("real pi: usage of a provider without a credential is unavailable; unknown providers are refused", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiTestApp(t, [createSettingsModule()], home, agentDir());
  const usage = (await (await call("/api/provider-usage/query", { providerId: "deepseek" })).json()) as any;
  assert.deepEqual(usage, { providerId: "deepseek", status: "auth-unavailable", message: "Connect this provider before querying usage." });
  assert.equal((await call("/api/provider-usage/query", { providerId: "anthropic" })).status, 400);
});
