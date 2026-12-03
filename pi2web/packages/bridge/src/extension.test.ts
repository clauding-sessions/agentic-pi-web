// The extension file itself, loaded in this process with a stand-in for pi's
// ExtensionAPI, against the real hub. bridge.integration.test.ts runs it in pi.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import bridge from "./extension.ts";
import { BridgeHub, type BridgeLink } from "./hub.ts";
import { ENV_SOCKET, ENV_TOKEN, type SessionReason } from "./protocol.ts";

type Handler = (event: { reason: string }, ctx?: unknown) => unknown;

/** One extension instance, as pi loads it at startup and again after a reload or a session switch. */
function load() {
  const handlers = new Map<string, Handler>();
  bridge({ on: (event: string, handler: Handler) => void handlers.set(event, handler) } as unknown as Parameters<typeof bridge>[0]);
  return {
    start: (reason: SessionReason, sessionId: string, prompt = `prompt of ${sessionId}`) =>
      handlers.get("session_start")!({ reason }, {
        cwd: "/work",
        sessionManager: { getSessionId: () => sessionId, getSessionFile: () => `/sessions/${sessionId}.jsonl` },
        getSystemPrompt: () => prompt,
      }),
    shutdown: (reason: string) => handlers.get("session_shutdown")!({ reason }),
  };
}

let hub: BridgeHub;
let link: BridgeLink;

beforeEach(async () => {
  Reflect.deleteProperty(globalThis, Symbol.for("pi2web.bridge"));
  hub = await BridgeHub.open({ log: { warn() {} } });
  link = hub.register();
  Object.assign(process.env, link.env);
});
afterEach(async () => {
  Reflect.deleteProperty(process.env, ENV_SOCKET);
  Reflect.deleteProperty(process.env, ENV_TOKEN);
  await hub.close();
});

test("connects in session_start, answers with the current session, follows reloads and switches", async () => {
  const first = load();
  assert.equal(process.env[ENV_TOKEN], undefined, "removed at load, before pi runs a tool");
  assert.equal(process.env[ENV_SOCKET], undefined);
  await first.start("startup", "s-1");
  // pi awaits session_start: by then the hub has the connection.
  assert.equal(link.connected, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(link.session, { reason: "startup", sessionId: "s-1", sessionFile: "/sessions/s-1.jsonl", cwd: "/work" });
  assert.equal(await link.ping(), "s-1");
  assert.equal(await link.systemPrompt(), "prompt of s-1");

  // A reload (or a session switch) loads a new instance into the same process.
  first.shutdown("reload");
  await assert.rejects(link.systemPrompt(), { message: "No session is active." });
  const second = load();
  await second.start("reload", "s-1", "reloaded prompt");
  assert.equal(await link.systemPrompt(), "reloaded prompt");
  second.shutdown("fork");
  const third = load();
  await third.start("fork", "s-2");
  assert.equal(await link.ping(), "s-2");
  assert.equal(link.session?.reason, "fork");
  await assert.rejects(link.request("nope" as "ping"), { message: "Unknown method." });

  third.shutdown("quit");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(link.connected, false);
});

test("does nothing in a pi that Pi2Web did not start", async () => {
  Reflect.deleteProperty(process.env, ENV_SOCKET);
  Reflect.deleteProperty(process.env, ENV_TOKEN);
  const ext = load();
  await ext.start("startup", "s-1");
  assert.equal(link.connected, false);
  ext.shutdown("quit");
});

test("pi starts anyway when the server refuses or is not there", async () => {
  process.env[ENV_TOKEN] = `${link.env[ENV_TOKEN]!.split(".")[0]}.${"x".repeat(43)}`;
  const refused = load();
  await refused.start("startup", "s-1");
  assert.equal(link.connected, false);

  Reflect.deleteProperty(globalThis, Symbol.for("pi2web.bridge"));
  process.env[ENV_SOCKET] = "/nonexistent/p2w/bridge.sock";
  process.env[ENV_TOKEN] = link.env[ENV_TOKEN];
  const started = Date.now();
  await load().start("startup", "s-1");
  assert.ok(Date.now() - started < 1_000);
  assert.equal(link.connected, false);
});
