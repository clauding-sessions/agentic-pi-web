import assert from "node:assert/strict";
import { connect, type Socket } from "node:net";
import { after, before, test } from "node:test";
import { BridgeHost, type BridgeChannel } from "./host.ts";
import { MAX_PENDING_CALLS, Peer } from "./peer.ts";
import { LineReader, MAX_HELLO_BYTES } from "./protocol.ts";

let host: BridgeHost;

before(async () => {
  host = await BridgeHost.listen();
  host.handle("echo", (channel, params) => ({ channel: channel.id, params }));
  host.handle("boom", () => {
    throw new Error("handler failed");
  });
});

after(() => host.close());

/** A bare client speaking the wire format, standing in for the extension. */
class FakeBridge {
  readonly socket: Socket;
  readonly frames: Record<string, unknown>[] = [];
  readonly closed: Promise<void>;
  private waiters: (() => void)[] = [];

  constructor(path: string) {
    this.socket = connect(path);
    let buffer = "";
    this.socket.on("data", (chunk) => {
      buffer += chunk.toString();
      for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
        this.frames.push(JSON.parse(buffer.slice(0, nl)) as Record<string, unknown>);
        buffer = buffer.slice(nl + 1);
        for (const wake of this.waiters.splice(0)) wake();
      }
    });
    this.socket.on("error", () => {});
    this.closed = new Promise((resolve) => this.socket.on("close", () => resolve()));
  }

  send(value: unknown): void {
    this.socket.write(`${JSON.stringify(value)}\n`);
  }

  hello(channel: BridgeChannel, overrides: Record<string, unknown> = {}): void {
    this.send({ type: "hello", version: 1, channel: channel.id, token: channel.env.P2W_BRIDGE_TOKEN, ...overrides });
  }

  async next(): Promise<Record<string, unknown>> {
    while (this.frames.length === 0) await new Promise<void>((resolve) => this.waiters.push(resolve));
    return this.frames.shift()!;
  }
}

async function connected(channel: BridgeChannel): Promise<FakeBridge> {
  const bridge = new FakeBridge(host.socketPath);
  bridge.hello(channel);
  assert.deepEqual(await bridge.next(), { type: "welcome", version: 1 });
  return bridge;
}

test("a channel hands pi the extension and its own secret", () => {
  const a = host.open();
  const b = host.open();
  assert.equal(a.args[0], "--extension");
  assert.match(a.args[1] ?? "", /extension\.ts$/);
  assert.equal(a.env.P2W_BRIDGE_SOCKET, host.socketPath);
  assert.notEqual(a.env.P2W_BRIDGE_TOKEN, b.env.P2W_BRIDGE_TOKEN);
  assert.match(a.env.P2W_BRIDGE_TOKEN ?? "", /^[\w-]{43}$/);
  a.close();
  b.close();
});

test("server calls the bridge and gets the answer", async () => {
  const channel = host.open();
  const bridge = await connected(channel);
  const answer = channel.call("ping", { n: 1 });
  const call = await bridge.next();
  assert.deepEqual(call, { type: "call", id: call.id, method: "ping", params: { n: 1 } });
  bridge.send({ type: "result", id: call.id, result: "pong" });
  assert.equal(await answer, "pong");

  const failing = channel.call("ping");
  const second = await bridge.next();
  bridge.send({ type: "error", id: second.id, message: "x".repeat(1000) });
  await assert.rejects(failing, (error: Error) => error.message.length === 300);
  channel.close();
  await bridge.closed;
});

test("the bridge calls the server's handlers and sends notifications", async () => {
  const channel = host.open();
  const bridge = await connected(channel);
  bridge.send({ type: "call", id: 7, method: "echo", params: [1] });
  assert.deepEqual(await bridge.next(), { type: "result", id: 7, result: { channel: channel.id, params: [1] } });
  bridge.send({ type: "call", id: 8, method: "boom" });
  assert.deepEqual(await bridge.next(), { type: "error", id: 8, message: "handler failed" });
  bridge.send({ type: "call", id: 9, method: "__proto__" });
  assert.equal((await bridge.next()).type, "error");

  const notified = new Promise((resolve) => channel.onNotify((method, params) => resolve({ method, params })));
  bridge.send({ type: "notify", method: "session_start", params: { reason: "startup" } });
  assert.deepEqual(await notified, { method: "session_start", params: { reason: "startup" } });
  channel.close();
});

test("a call waits for the bridge to connect, within its timeout", async () => {
  const channel = host.open();
  await assert.rejects(channel.call("ping", undefined, { timeoutMs: 50 }), /not connected/);
  const answer = channel.call("ping", undefined, { timeoutMs: 2_000 });
  const bridge = await connected(channel);
  const call = await bridge.next();
  bridge.send({ type: "result", id: call.id, result: 1 });
  assert.equal(await answer, 1);
  const silent = channel.call("ping", undefined, { timeoutMs: 50 });
  await assert.rejects(silent, /did not answer ping in time/);
  channel.close();
});

test("a newer connection replaces the older one; the older one's calls fail", async () => {
  const channel = host.open();
  const first = await connected(channel);
  const pending = channel.call("ping").catch((error: Error) => error.message);
  await first.next();
  const second = await connected(channel);
  await first.closed;
  assert.equal(await pending, "The bridge disconnected.");
  const answer = channel.call("ping");
  const call = await second.next();
  second.send({ type: "result", id: call.id, result: "from second" });
  assert.equal(await answer, "from second");
  channel.close();
});

test("refused: wrong secret, unknown channel, other version, extra fields, more than a hello", async () => {
  const channel = host.open();
  const other = host.open();
  const attempts: [string, (bridge: FakeBridge) => void][] = [
    ["wrong secret", (b) => b.hello(channel, { token: other.env.P2W_BRIDGE_TOKEN })],
    ["unknown channel", (b) => b.hello(channel, { channel: "nope" })],
    ["other version", (b) => b.hello(channel, { version: 2 })],
    ["extra field", (b) => b.hello(channel, { admin: true })],
    ["not json", (b) => b.socket.write("hello\n")],
    ["call first", (b) => b.send({ type: "call", id: 1, method: "echo" })],
    ["hello and more", (b) => b.socket.write(`${JSON.stringify({ type: "hello", version: 1, channel: channel.id, token: channel.env.P2W_BRIDGE_TOKEN })}\n{}\n`)],
    ["huge hello", (b) => b.socket.write("x".repeat(MAX_HELLO_BYTES + 1))],
  ];
  for (const [name, attempt] of attempts) {
    const refused = host.status().refused;
    const bridge = new FakeBridge(host.socketPath);
    attempt(bridge);
    await bridge.closed;
    assert.deepEqual(bridge.frames, [], name);
    assert.equal(host.status().refused, refused + 1, name);
  }
  assert.equal(channel.state, "waiting");
  channel.close();
  other.close();
});

test("a malformed frame after the handshake ends the connection", async () => {
  const channel = host.open();
  const bridge = await connected(channel);
  bridge.send({ type: "result", id: "one" });
  await bridge.closed;
  assert.equal(channel.state, "waiting");
  channel.close();
});

test("closing a channel ends its connection and its waiting calls", async () => {
  const channel = host.open();
  const bridge = await connected(channel);
  const pending = channel.call("ping");
  await bridge.next();
  channel.close();
  await assert.rejects(pending, /disconnected/);
  await bridge.closed;
  assert.equal(host.status().channels, 0);
});

test("line reader: splits, joins chunks, refuses long lines", () => {
  const reader = new LineReader(8);
  assert.deepEqual(reader.push(Buffer.from("ab")), []);
  assert.deepEqual(reader.push(Buffer.from("c\nde\nf")), ["abc", "de"]);
  assert.deepEqual(reader.push(Buffer.from("\n")), ["f"]);
  assert.equal(reader.push(Buffer.from("123456789")), undefined);
  assert.equal(new LineReader(4).push(Buffer.from("12\n345678\n")), undefined);
});

test("peer: refuses calls past the pending limit", async () => {
  const sent: unknown[] = [];
  const peer = new Peer({ send: (frame) => sent.push(frame), handlers: new Map() });
  const calls = Array.from({ length: MAX_PENDING_CALLS }, () => peer.call("x", undefined, 10_000).catch(() => "closed"));
  await assert.rejects(peer.call("x", undefined, 10_000), /Too many/);
  peer.close();
  assert.deepEqual(new Set(await Promise.all(calls)), new Set(["closed"]));
  await assert.rejects(peer.call("x", undefined, 10), /not connected/);
  assert.equal(sent.length, MAX_PENDING_CALLS);
});
