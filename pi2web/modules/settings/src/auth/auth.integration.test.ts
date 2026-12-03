// Provider sign-in against the real system pi: the list comes from the
// control pi's bridge, the API key login and logout run `pi auth` in a
// terminal and change pi's auth.json, an account sign-in streams pi's URL and
// paste prompt and stops pi when the page leaves, and a provider an extension
// adds is refused with the reason.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { writeMockAgentDir } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip, testBridge } from "@pi2web/server/testing";
import { createSettingsModule } from "../index.ts";
import { EXTENSION_PROVIDER } from "./login-flow.ts";

let home: string;
let agentDir: string;

before(() => {
  if (skip) return;
  home = mkdtempSync(join(tmpdir(), "p2w-auth-"));
  agentDir = join(home, "agent");
  writeMockAgentDir(agentDir, "http://127.0.0.1:9/v1");
  mkdirSync(join(agentDir, "extensions"));
  writeFileSync(
    join(agentDir, "extensions", "corp.ts"),
    `export default function (pi) {
  pi.registerProvider("ext-corp", { name: "Ext Corp", baseUrl: "https://ext.corp.test/v1", api: "openai-completions", apiKey: "EXT_CORP_KEY", models: [{ id: "c-1", name: "C1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 }] });
}
`,
  );
});
after(() => {
  if (skip) return;
  rmSync(home, { recursive: true, force: true });
});

const storedTypes = (): Record<string, string> => {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8")) as Record<string, { type: string }>).map(([id, c]) => [id, c.type]));
  } catch {
    return {};
  }
};

async function app(t: { after(fn: () => unknown): void }) {
  return realPiTestApp(t, [createSettingsModule()], home, agentDir, await testBridge(t));
}

/** Reads SSE events until `until` says stop; then the stream is cancelled, as when the page leaves. */
async function readEvents(response: Response, until: (event: any, events: any[]) => boolean | Promise<boolean>): Promise<any[]> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const events: any[] = [];
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return events;
    buffer += value;
    let end;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = /^data: ?(.*)$/m.exec(block)?.[1];
      if (data === undefined) continue;
      const event = JSON.parse(data);
      events.push(event);
      if (await until(event, events)) {
        await reader.cancel();
        return events;
      }
    }
  }
}

const loginsRunning = (provider: string): number => {
  try {
    return execFileSync("pgrep", ["-f", `auth login ${provider}`], { encoding: "utf8" }).split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
};

test("real pi: the provider list names pi's logins, models.json and extension providers", { skip, timeout: 90_000 }, async (t) => {
  const { call } = await app(t);
  const list = (await (await call("/api/auth/providers")).json()) as any;
  assert.ok(list.oauthProviders.some((p: any) => p.id === "anthropic" && p.loggedIn === false));
  assert.deepEqual(list.providers, list.oauthProviders);
  const openai = list.apiKeyProviders.find((p: any) => p.id === "openai");
  assert.equal(openai?.configured, false);
  assert.equal(list.providerNames.mock, "mock");
  assert.equal(list.providerNames["ext-corp"], "Ext Corp");
});

test("real pi: an API key is saved and removed by pi; the other kind's removal is refused", { skip, timeout: 120_000 }, async (t) => {
  const { call } = await app(t);
  assert.equal((await call("/api/auth/api-key/openai", { apiKey: " " })).status, 400);
  const saved = await call("/api/auth/api-key/openai", { apiKey: "sk-test-p2w" });
  assert.deepEqual(await saved.json(), { success: true });
  assert.equal(storedTypes().openai, "api_key");
  assert.ok(!readFileSync(join(agentDir, "auth.json"), "utf8").includes("p2w-noopen"));
  const list = (await (await call("/api/auth/providers")).json()) as any;
  assert.equal(list.apiKeyProviders.find((p: any) => p.id === "openai")?.configured, true);

  const wrongKind = await call("/api/auth/logout/openai", {});
  assert.equal(wrongKind.status, 409);
  assert.match(((await wrongKind.json()) as any).error, /API key, not OAuth/);
  assert.deepEqual(await (await call("/api/auth/api-key/openai", undefined, "DELETE")).json(), { success: true });
  assert.equal(storedTypes().openai, undefined);
  // Nothing stored: nothing to do.
  assert.deepEqual(await (await call("/api/auth/logout/anthropic", {})).json(), { ok: true });
});

test("real pi: a stored key that does not resolve is listed as such until it is removed", { skip, timeout: 120_000 }, async (t) => {
  const { call } = await app(t);
  const deepseek = async () => ((await (await call("/api/auth/providers")).json()) as any).apiKeyProviders.find((p: any) => p.id === "deepseek");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "!false" } }), { mode: 0o600 });
  const unresolved = await deepseek();
  assert.equal(unresolved.configured, false);
  assert.equal(unresolved.unresolved, true);
  assert.deepEqual(await (await call("/api/auth/api-key/deepseek", undefined, "DELETE")).json(), { success: true });
  assert.deepEqual(storedTypes(), {});
  assert.equal((await deepseek()).unresolved, undefined);

  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "!echo sk-p2w-test" } }), { mode: 0o600 });
  const configured = await deepseek();
  // Changed outside Pi2Web (pi's terminal app): the control pi starts afresh to see it.
  assert.equal(configured.configured, true);
  assert.equal(configured.unresolved, undefined);
  rmSync(join(agentDir, "auth.json"));
});

test("real pi: an account sign-in streams the URL and the paste prompt; leaving stops pi", { skip, timeout: 90_000 }, async (t) => {
  const { call } = await app(t);
  const response = await call("/api/auth/login/anthropic");
  assert.equal(response.headers.get("content-type")?.split(";")[0], "text/event-stream");
  const events = await readEvents(response, async (event) => {
    if (event.type !== "prompt_request") return false;
    const unknown = await call("/api/auth/login/anthropic", { token: "anthropic-nope", code: "x" });
    assert.equal(unknown.status, 404);
    const otherProvider = await call("/api/auth/login/openai", { token: event.token, code: "x" });
    assert.equal(otherProvider.status, 404);
    return true;
  });
  assert.deepEqual(events.map((e) => e.type), ["auth", "prompt_request"]);
  const [auth, prompt] = events;
  assert.match(auth.url, /^https:\/\/claude\.ai\/oauth\/authorize\?/);
  assert.match(auth.instructions, /paste the final redirect URL/);
  assert.equal(prompt.token, auth.token);
  assert.match(prompt.message, /paste the authorization code/);
  for (let i = 0; i < 50 && loginsRunning("anthropic") > 0; i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(loginsRunning("anthropic"), 0);
  assert.equal((await call("/api/auth/login/anthropic", { token: auth.token, code: "x" })).status, 404);
});

test("real pi: a provider an extension adds cannot sign in here; a models.json one asks for its key", { skip, timeout: 90_000 }, async (t) => {
  const { call } = await app(t);
  assert.deepEqual(await readEvents(await call("/api/auth/login/ext-corp"), () => false), [{ type: "error", message: EXTENSION_PROVIDER }]);
  const key = await call("/api/auth/api-key/ext-corp", { apiKey: "k" });
  assert.equal(key.status, 400);
  assert.equal(((await key.json()) as any).error, EXTENSION_PROVIDER);
  // A models.json provider signs in with its API key: pi asks for it.
  const keyPrompt = await readEvents(await call("/api/auth/login/mock"), (event) => event.type === "prompt_request");
  assert.deepEqual(keyPrompt.map((e) => [e.type, e.message]), [["prompt_request", "Enter API key"]]);
  assert.equal((await call("/api/auth/login/-x")).status, 400);
});

test("real pi: the usage query asks through the control pi; an unconnected provider says so", { skip, timeout: 60_000 }, async (t) => {
  const { call } = await app(t);
  assert.deepEqual(await (await call("/api/provider-usage/query", { providerId: "deepseek" })).json(), {
    providerId: "deepseek",
    status: "auth-unavailable",
    message: "Connect this provider before querying usage.",
  });
  assert.equal((await call("/api/provider-usage/query", { providerId: "mock" })).status, 400);
});
