/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// T10.1's acceptance against the real system pi and the mock model: a
// subscribed browser gets a push when a session's run ends, encrypted for it,
// named after the session; a stopped run sends none.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createNotifyModule, type PushSender } from "@pi2web/module-notify";
import { testBrowser } from "@pi2web/module-notify/test-support";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;

before(async () => {
  home = mkdtempSync(join(tmpdir(), "p2w-push-real-"));
  llm = await startMockLlm({ delayMs: 50, reply: (request: any) => (JSON.stringify(request.messages ?? []).includes("long") ? Array.from({ length: 200 }, () => "x ") : ["Done."]) });
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
});

after(async () => {
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

async function until<T>(read: () => T | Promise<T>, what: string, ms = 30_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const value = await read();
    if (value) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}

test("real pi: a finished run pushes to the subscribed browser; a stopped one does not", { skip, timeout: 120_000 }, async (t) => {
  const sent: { endpoint: string; body: Uint8Array }[] = [];
  const send: PushSender = (request) => {
    sent.push(request);
    return Promise.resolve(201);
  };
  const modules = [...MODULES.filter((module) => module.name !== "notify"), createNotifyModule({ send })];
  const { call, processes } = realPiTestApp(t, modules, home, join(home, "agent"));
  const browser = testBrowser();
  const subscribed = await call("/api/push/subscribe", { subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/real", keys: browser.keys }, locale: "de" });
  assert.equal(subscribed.status, 200);

  const { sessionId } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "hello" }));
  await until(() => sent.length === 1, "the push");
  const payload = JSON.parse(browser.decrypt(sent[0]?.body ?? new Uint8Array()).toString());
  assert.equal(payload.body, "Aufgabe erledigt.");
  assert.equal(payload.url, `/?session=${sessionId}`);
  assert.equal(payload.tag, `pi-session-complete:${sessionId}`);
  // Named as pi names the session (set_session_name), else "Session abgeschlossen".
  const name = (await json(call(`/api/agent/${sessionId}?systemPrompt=0`))).state?.sessionName;
  assert.equal(payload.title, name || "Session abgeschlossen");

  await call(`/api/agent/${sessionId}`, { type: "set_session_name", name: "Release notes" });
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "again" });
  await until(() => sent.length === 2, "the second push");
  assert.equal(JSON.parse(browser.decrypt(sent[1]?.body ?? new Uint8Array()).toString()).title, "Release notes");

  // Stopped: no task finished.
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "long" });
  await until(() => processes.get(sessionId)?.running, "the long run");
  await call(`/api/agent/${sessionId}`, { type: "abort" });
  await until(() => processes.get(sessionId)?.running === false, "the stop");
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(sent.length, 2);
});
