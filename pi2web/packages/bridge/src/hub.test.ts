import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, existsSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { BridgeError, BridgeHub, type BridgeLink } from "./hub.ts";
import { ENV_SOCKET, ENV_TOKEN } from "./protocol.ts";

const warnings: string[] = [];
const log = { warn: (message: string) => warnings.push(message) };
let hub: BridgeHub;

beforeEach(async () => {
  warnings.length = 0;
  hub = await BridgeHub.open({ log, helloTimeoutMs: 300 });
});
afterEach(() => hub.close());

/** A raw client on the hub's socket: what a bridge, or anything else, can send. */
function client(): { socket: Socket; lines: Record<string, unknown>[]; closed: Promise<void>; next(): Promise<Record<string, unknown>> } {
  const socket = connect(hub.socketPath);
  const lines: Record<string, unknown>[] = [];
  const waiters: ((line: Record<string, unknown>) => void)[] = [];
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("error", () => {});
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n")) {
      const line = JSON.parse(buffer.slice(0, end)) as Record<string, unknown>;
      buffer = buffer.slice(end + 1);
      const waiter = waiters.shift();
      if (waiter) waiter(line);
      else lines.push(line);
    }
  });
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  const next = () => {
    const line = lines.shift();
    return line ? Promise.resolve(line) : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve));
  };
  return { socket, lines, closed, next };
}

const send = (socket: Socket, message: unknown) => socket.write(`${JSON.stringify(message)}\n`);
const hello = (link: BridgeLink, token = link.env[ENV_TOKEN]) => ({ type: "hello", protocol: 1, token, pid: 1234 });

async function connected(link: BridgeLink) {
  const c = client();
  send(c.socket, hello(link));
  assert.deepEqual(await c.next(), { type: "welcome", protocol: 1 });
  return c;
}

test("a link's token is accepted once; requests, answers and session notices go through", async () => {
  const link = hub.register();
  assert.equal(link.env[ENV_SOCKET], hub.socketPath);
  assert.match(link.env[ENV_TOKEN]!, /^[\w-]{12}\.[\w-]{43}$/);
  assert.equal(link.connected, false);
  await assert.rejects(link.ping(), BridgeError);

  const c = await connected(link);
  assert.equal(link.connected, true);
  const sessions: unknown[] = [];
  link.onSession((session) => sessions.push(session));
  send(c.socket, { type: "session", reason: "startup", sessionId: "s-1", sessionFile: "/x/s.jsonl", cwd: "/x" });

  const prompt = link.systemPrompt();
  const request = await c.next();
  assert.deepEqual(request, { type: "request", id: request.id, method: "get_system_prompt" });
  send(c.socket, { type: "response", id: request.id, ok: true, data: { systemPrompt: "You are pi." } });
  assert.equal(await prompt, "You are pi.");
  assert.deepEqual(sessions, [{ reason: "startup", sessionId: "s-1", sessionFile: "/x/s.jsonl", cwd: "/x" }]);
  assert.equal(link.session?.sessionId, "s-1");

  const failing = link.ping();
  const ping = await c.next();
  send(c.socket, { type: "response", id: ping.id, ok: false, error: "No session is active." });
  await assert.rejects(failing, { name: "BridgeError", message: "No session is active." });

  // The token is spent: a second connection with it is refused, the first stays.
  const again = client();
  send(again.socket, hello(link));
  await again.closed;
  assert.equal(link.connected, true);
  assert.deepEqual(warnings, ["refused a bridge connection: unknown or spent token"]);
});

test("unknown tokens, a wrong secret, malformed hellos and silence are refused", async () => {
  const link = hub.register();
  const [id] = link.env[ENV_TOKEN]!.split(".");
  for (const token of [`${id}.${"A".repeat(43)}`, `${id}.`, "nope.nope", `${id}`, "__proto__.x"]) {
    const c = client();
    send(c.socket, hello(link, token));
    await c.closed;
  }
  for (const line of ["not json", JSON.stringify({ ...hello(link), protocol: 2 }), JSON.stringify({ ...hello(link), extra: 1 })]) {
    const c = client();
    c.socket.write(`${line}\n`);
    await c.closed;
  }
  // No hello: closed after the timeout. A long first line: closed before its end.
  await client().closed;
  const long = client();
  long.socket.write("x".repeat(8192));
  await long.closed;
  // The link is still unclaimed.
  await connected(link);
});

test("a disposed link's token stops working and its connection closes", async () => {
  const unused = hub.register();
  unused.dispose();
  const c = client();
  send(c.socket, hello(unused));
  await c.closed;

  const link = hub.register();
  const live = await connected(link);
  const pending = assert.rejects(link.ping(), { message: "The bridge disconnected." });
  await live.next();
  link.dispose();
  await live.closed;
  await pending;
  assert.equal(link.connected, false);
});

test("a request without an answer times out; malformed lines are ignored; a lost connection is not replaced", async () => {
  const link = hub.register();
  const c = await connected(link);
  await assert.rejects(link.request("ping", undefined, 50), { message: "The bridge did not answer in time." });
  // A late answer finds nothing waiting.
  send(c.socket, { type: "response", id: (await c.next()).id, ok: true, data: {} });
  send(c.socket, { type: "session", reason: "startup", sessionId: "../x", cwd: "relative" });
  send(c.socket, { type: "nonsense" });
  const ping = link.ping();
  const request = await c.next();
  send(c.socket, { type: "response", id: request.id, ok: true, data: { sessionId: 7 } });
  await assert.rejects(ping, { name: "ZodError" });
  assert.equal(link.session, undefined);
  assert.equal(warnings.filter((w) => w === "a bridge sent a malformed line").length, 2);

  c.socket.destroy();
  await c.closed;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(link.connected, false);
  const again = client();
  send(again.socket, hello(link));
  await again.closed;
});

test("the socket is private and goes away with the hub", async () => {
  const dir = join(hub.socketPath, "..");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(hub.socketPath).mode & 0o777, 0o600);
  const link = hub.register();
  const c = await connected(link);
  await hub.close();
  await c.closed;
  assert.equal(existsSync(dir), false);
  assert.throws(() => hub.register(), BridgeError);
  hub = await BridgeHub.open({ log });
});

test("a temp directory too long for a socket path is refused", async () => {
  const parent = mkdtempSync(join(tmpdir(), "p2w-long-"));
  try {
    const deep = join(parent, "x".repeat(100));
    const { mkdirSync } = await import("node:fs");
    mkdirSync(deep);
    await assert.rejects(BridgeHub.open({ log, parentDir: deep }), BridgeError);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
