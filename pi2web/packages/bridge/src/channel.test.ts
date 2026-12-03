import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChannelError, Peer, RecordSocket, parseMessage, shortError } from "./channel.ts";

/** Two connected sockets over a Unix socket in a fresh folder. */
async function socketPair(t: { after(fn: () => unknown): void }): Promise<[Socket, Socket]> {
  const dir = mkdtempSync(join(tmpdir(), "p2w-ch-"));
  const path = join(dir, "s.sock");
  const server = createServer();
  const accepted = new Promise<Socket>((resolve) => server.once("connection", resolve));
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const client = connect(path);
  const serverSide = await accepted;
  t.after(() => {
    client.destroy();
    serverSide.destroy();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return [client, serverSide];
}

test("records survive chunking, and U+2028 inside a string is no line break", async (t) => {
  const [a, b] = await socketPair(t);
  const reader = new RecordSocket(b, 1024);
  const seen: unknown[] = [];
  reader.onRecord((record) => seen.push(record));
  const text = JSON.stringify({ s: "line sep" });
  a.write(text.slice(0, 5));
  a.write(`${text.slice(5)}\n{"n":`);
  a.write("2}\n\n");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(seen, [{ s: "line sep" }, { n: 2 }]);
});

test("a record over the limit or one that is not JSON ends the connection", async (t) => {
  for (const bad of ["x".repeat(2000), "not json\n"]) {
    const [a, b] = await socketPair(t);
    const reader = new RecordSocket(b, 1024);
    a.write(bad);
    await reader.closed;
    assert.equal(reader.open, false);
  }
});

test("a listener added while a record is delivered does not see that record", async (t) => {
  const [a, b] = await socketPair(t);
  const reader = new RecordSocket(b, 1024);
  const late: unknown[] = [];
  const first = new Promise<void>((resolve) => {
    reader.onRecord(() => {
      reader.onRecord((record) => late.push(record));
      resolve();
    });
  });
  a.write('{"hello":1}\n');
  await first;
  a.write('{"next":2}\n');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(late, [{ next: 2 }]);
});

test("parseMessage accepts the three kinds and nothing else", () => {
  assert.deepEqual(parseMessage({ type: "request", id: "s1", method: "ping" }), { type: "request", id: "s1", method: "ping", params: undefined });
  assert.deepEqual(parseMessage({ type: "response", id: "s1", ok: true, result: 1 }), { type: "response", id: "s1", ok: true, result: 1 });
  assert.equal(parseMessage({ type: "response", id: "s1", ok: false, error: "x".repeat(1000) })?.type, "response");
  assert.equal((parseMessage({ type: "response", id: "s1", ok: false, error: "x".repeat(1000) }) as { error: string }).error.length, 300);
  assert.deepEqual(parseMessage({ type: "event", name: "e", data: [1] }), { type: "event", name: "e", data: [1] });
  for (const bad of [null, [], "x", { type: "hello" }, { type: "request", id: "", method: "m" }, { type: "request", id: "1", method: "m".repeat(65) },
    { type: "response", id: "1" }, { type: "response", id: "1", ok: false }, { type: "event", name: 3 }]) {
    assert.equal(parseMessage(bad), undefined, JSON.stringify(bad));
  }
});

test("shortError keeps the first line only", () => {
  assert.equal(shortError(new Error("first\n    at stack")), "first");
  assert.equal(shortError("a string"), "failed");
});

test("peers ask, answer and send events in both directions", async (t) => {
  const [a, b] = await socketPair(t);
  const left = new Peer(new RecordSocket(a, 1024), "l");
  const right = new Peer(new RecordSocket(b, 1024), "r");
  right.handle("double", (params) => (params as number) * 2);
  left.handle("fail", () => {
    throw new Error("broken\nstack");
  });
  assert.equal(await left.request("double", 21, 1_000), 42);
  await assert.rejects(right.request("fail", undefined, 1_000), (error) => error instanceof ChannelError && error.message === "broken");
  await assert.rejects(right.request("missing", undefined, 1_000), /Unknown method: missing/);
  const event = new Promise((resolve) => left.onEvent(resolve));
  right.emit("tick", { n: 1 });
  assert.deepEqual(await event, { type: "event", name: "tick", data: { n: 1 } });
});

test("a request times out, and pending requests fail when the connection closes", async (t) => {
  const [a, b] = await socketPair(t);
  const left = new Peer(new RecordSocket(a, 1024), "l");
  const right = new Peer(new RecordSocket(b, 1024), "r");
  right.handle("never", () => new Promise(() => {}));
  await assert.rejects(left.request("never", undefined, 50), /did not answer never in time/);
  const pending = left.request("never", undefined, 5_000);
  right.close();
  await assert.rejects(pending, /closed/);
  await assert.rejects(left.request("never", undefined, 50), /not connected/);
});

test("a malformed message after the handshake ends the connection", async (t) => {
  const [a, b] = await socketPair(t);
  const peer = new Peer(new RecordSocket(b, 1024), "r");
  a.write('{"type":"request","id":"1"}\n');
  await peer.records.closed;
  assert.equal(peer.open, false);
});

test("more than 64 requests at once are refused, not queued", async (t) => {
  const [a, b] = await socketPair(t);
  const left = new Peer(new RecordSocket(a, 1024 * 1024), "l");
  const right = new Peer(new RecordSocket(b, 1024 * 1024), "r");
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  right.handle("wait", () => gate.then(() => "done"));
  const calls = Array.from({ length: 65 }, () => left.request("wait", undefined, 2_000));
  await assert.rejects(calls[64]!, /Too many requests/);
  release();
  assert.deepEqual(await Promise.all(calls.slice(0, 64)), Array(64).fill("done"));
});
