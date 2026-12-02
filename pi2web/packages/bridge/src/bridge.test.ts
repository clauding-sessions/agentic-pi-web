// The bridge without pi: the extension module runs in this process against a
// stand-in for pi's extension API, and connects to a real host over its socket.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import { encodeRecord } from "@pi2web/pi-rpc/jsonl";
import bridge from "./extension.ts";
import { BridgeHost, type BridgeLaunch } from "./host.ts";
import type { BridgeLink } from "./link.ts";
import { LIVENESS_REGISTRY_KEY, livenessRegistry } from "./liveness.ts";
import { ENV_KEY_FILE, ENV_SOCKET, type BridgeEvent } from "./protocol.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

let host: BridgeHost;
const warnings: string[] = [];

beforeEach(async () => {
  warnings.length = 0;
  Reflect.deleteProperty(globalThis, Symbol.for("pi2web/bridge/v1"));
  host = await BridgeHost.start({ log: { warn: (message) => warnings.push(message) }, helloTimeoutMs: 500 });
});
afterEach(() => host.close());

/** pi's side: loads the extension the way pi does, with the launch's environment. */
function loadExtension(launch: BridgeLaunch) {
  Object.assign(process.env, launch.env);
  const handlers = new Map<string, Handler>();
  bridge({ on: (event: string, handler: Handler) => handlers.set(event, handler) } as never);
  const ctx = (sessionId: string, systemPrompt = "You are pi.") => ({
    sessionManager: { getSessionId: () => sessionId, getSessionFile: () => `/sessions/${sessionId}.jsonl` },
    getSystemPrompt: () => systemPrompt,
  });
  return {
    start: (sessionId: string, reason = "startup", systemPrompt?: string) => handlers.get("session_start")?.({ reason }, ctx(sessionId, systemPrompt)),
    shutdown: () => handlers.get("session_shutdown")?.({}, undefined),
  };
}

function events(link: BridgeLink): BridgeEvent[] {
  const seen: BridgeEvent[] = [];
  link.onEvent((event) => seen.push(event));
  return seen;
}

test("roundtrip: the extension connects with its key, reports its session, and answers the server", async () => {
  const launch = host.launch();
  assert.deepEqual(launch.args.slice(0, 1), ["--extension"]);
  const keyFile = launch.env[ENV_KEY_FILE]!;
  assert.equal(statSync(keyFile).mode & 0o777, 0o600);
  const pi = loadExtension(launch);
  // Gone before any tool could run: neither in the environment nor on disk.
  assert.equal(process.env[ENV_SOCKET], undefined);
  assert.equal(process.env[ENV_KEY_FILE], undefined);
  assert.equal(existsSync(keyFile), false);

  const started = pi.start("s1");
  const link = await launch.connected;
  const seen = events(link);
  await started;
  assert.equal(link.pid, process.pid);
  assert.deepEqual(await link.request("ping"), { sessionId: "s1" });
  assert.deepEqual(await link.request("get_system_prompt"), { systemPrompt: "You are pi." });
  await waitFor(() => seen.length > 0);
  assert.deepEqual(seen, [{ name: "session", data: { reason: "startup", sessionId: "s1", sessionFile: "/sessions/s1.jsonl" } }]);

  // A replaced session: the new instance lends its context, and says so.
  pi.shutdown();
  await assert.rejects(link.request("ping"), /No session is active/);
  const next = loadExtension(launch);
  await next.start("s2", "new", "Other prompt");
  assert.deepEqual(await link.request("ping"), { sessionId: "s2" });
  await waitFor(() => seen.length > 1);
  assert.equal(seen[1]?.name === "session" && seen[1].data.reason, "new");
});

test("liveness: the registry Pi Web's extensions use, asked for the session the process serves", async () => {
  const launch = host.launch();
  const pi = loadExtension(launch);
  await pi.start("s1");
  const link = await launch.connected;
  const registry = (globalThis as Record<PropertyKey, unknown>)[Symbol.for(LIVENESS_REGISTRY_KEY)];
  assert.equal(registry, livenessRegistry());
  assert.deepEqual(await link.request("liveness"), { active: false });
  let busy = true;
  const release = livenessRegistry().register({ name: "jobs", sessionId: "s1", isActive: () => busy });
  const other = livenessRegistry().register({ name: "elsewhere", sessionId: "s9", isActive: () => true });
  assert.deepEqual(await link.request("liveness"), { active: true });
  busy = false;
  assert.deepEqual(await link.request("liveness"), { active: false });
  const failing = livenessRegistry().register({ name: "broken", sessionId: "s1", isActive: () => { throw new Error("x"); } });
  assert.deepEqual(await link.request("liveness"), { active: true }, "a failing provider keeps the session");
  release();
  other();
  failing();
});

test("a wrong or reused key, an oversized or missing hello, are refused", async () => {
  const launch = host.launch();
  const key = JSON.parse(readFileSync(launch.env[ENV_KEY_FILE]!, "utf8")) as { id: string; token: string };
  const wrong = { ...key, token: key.token.replace(/^./, key.token[0] === "a" ? "b" : "a") };
  assert.equal(await hello(wrong), "closed");
  assert.equal(await raw(`${"x".repeat(2000)}`), "closed", "no LF within the hello limit");
  assert.equal(await raw(""), "closed", "silence ends at the hello timeout");
  assert.equal(await hello({ ...key, protocol: 2 }), "closed");
  // The right key still works once, then never again.
  assert.equal(await hello(key), "welcome");
  await launch.connected;
  assert.equal(await hello(key), "closed");
  assert.ok(warnings.some((w) => w.includes("invalid key")));
});

test("a launch that is cancelled or expires no longer works, and its key file is gone", async () => {
  const launch = host.launch();
  const keyFile = launch.env[ENV_KEY_FILE]!;
  const key = JSON.parse(readFileSync(keyFile, "utf8")) as { id: string; token: string };
  launch.cancel();
  await assert.rejects(launch.connected, /cancelled/);
  assert.equal(existsSync(keyFile), false);
  assert.equal(await hello(key), "closed");

  const short = await BridgeHost.start({ log: { warn() {} }, launchTimeoutMs: 50 });
  const expiring = short.launch();
  await assert.rejects(expiring.connected, /did not connect in time/);
  assert.equal(existsSync(expiring.env[ENV_KEY_FILE]!), false);
  await short.close();
});

test("the folder is private, and closing removes it", async () => {
  const dir = host.socketPath.replace(/\/bridge\.sock$/, "");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(host.socketPath).mode & 0o777, 0o600);
  const launch = host.launch();
  await host.close();
  await assert.rejects(launch.connected);
  assert.equal(existsSync(dir), false);
});

test("a frame that does not validate ends the connection; unknown methods are refused", async () => {
  const launch = host.launch();
  const key = JSON.parse(readFileSync(launch.env[ENV_KEY_FILE]!, "utf8")) as { id: string; token: string };
  const socket = await connected();
  const lines: unknown[] = [];
  let buffered = "";
  socket.on("data", (chunk) => {
    buffered += String(chunk);
    for (let end; (end = buffered.indexOf("\n")) !== -1; buffered = buffered.slice(end + 1)) lines.push(JSON.parse(buffered.slice(0, end)));
  });
  socket.write(encodeRecord({ type: "hello", protocol: 1, ...key, pid: 42 }));
  const link = await launch.connected;
  socket.write(encodeRecord({ type: "request", id: 1, method: "unheard_of" }));
  await waitFor(() => lines.length === 2);
  assert.deepEqual(lines, [
    { type: "welcome", protocol: 1 },
    { type: "response", id: 1, ok: false, error: "Unknown bridge method: unheard_of" },
  ]);
  // An event the server does not know is dropped; a malformed frame closes.
  socket.write(encodeRecord({ type: "event", name: "session", data: { reason: "nonsense", sessionId: "x" } }));
  socket.write("{not json\n");
  await link.closed;
  assert.equal(link.open, false);
  await assert.rejects(link.request("ping"), /not connected/);
  socket.destroy();
});

async function connected(): Promise<Socket> {
  const socket = connect(host.socketPath);
  await new Promise((resolve) => socket.once("connect", resolve));
  return socket;
}

async function raw(line: string): Promise<"welcome" | "closed"> {
  const socket = await connected();
  if (line) socket.write(line);
  return new Promise((resolve) => {
    socket.once("data", (chunk) => resolve(String(chunk).includes("welcome") ? "welcome" : "closed"));
    socket.once("close", () => resolve("closed"));
  });
}

function hello(fields: Record<string, unknown>): Promise<"welcome" | "closed"> {
  return raw(encodeRecord({ type: "hello", protocol: 1, pid: 42, ...fields }));
}

async function waitFor(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(ok());
}
