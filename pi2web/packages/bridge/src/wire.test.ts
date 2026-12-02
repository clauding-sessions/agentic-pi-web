import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BRIDGE_PROTOCOL, BridgeError, Peer, parseServerFrame, readFrames, writeFrame, type Frame, type RequestHandler } from "./wire.ts";

/** Two connected sockets over a Unix socket in a fresh directory. */
async function pair(t: { after(fn: () => unknown): void }): Promise<[Socket, Socket]> {
  const dir = mkdtempSync(join(tmpdir(), "p2w-wire-"));
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(join(dir, "s"), resolve));
  const accepted = new Promise<Socket>((resolve) => server.once("connection", resolve));
  const client = createConnection(join(dir, "s"));
  const [a, b] = [client, await accepted];
  t.after(() => {
    a.destroy();
    b.destroy();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return [a, b];
}

const anyFrame = (value: unknown) => value as Frame;
const closed = (socket: Socket) => new Promise<void>((resolve) => (socket.destroyed ? resolve() : socket.once("close", () => resolve())));

function peers(a: Socket, b: Socket, handlersA = new Map<string, RequestHandler>(), handlersB = new Map<string, RequestHandler>(), timeoutMs?: number) {
  const pa = new Peer(a, handlersA, { defaultTimeoutMs: timeoutMs });
  const pb = new Peer(b, handlersB, { defaultTimeoutMs: timeoutMs, maxPending: 2 });
  readFrames(a, 1024, anyFrame, (f) => pa.receive(f));
  readFrames(b, 1024, anyFrame, (f) => pb.receive(f));
  return [pa, pb] as const;
}

test("requests are answered in both directions; events reach every listener", async (t) => {
  const [a, b] = await pair(t);
  const [pa, pb] = peers(a, b, new Map([["add", (p) => (p as number[]).reduce((x, y) => x + y, 0)]]), new Map([["echo", async (p) => p]]));
  assert.equal(await pb.request("add", [1, 2, 3]), 6);
  assert.deepEqual(await pa.request("echo", { text: "a b\nc" }), { text: "a b\nc" }, "line separators inside strings are no frame boundaries");
  const heard: unknown[] = [];
  pa.onEvent(() => {
    throw new Error("a broken listener");
  });
  pa.onEvent((name, data) => heard.push([name, data]));
  pb.emit("started", { n: 1 });
  pb.emit("bare");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(heard, [["started", { n: 1 }], ["bare", undefined]]);
});

test("an unknown method and a failing handler answer short errors; only a BridgeError's text crosses", async (t) => {
  const [a, b] = await pair(t);
  const handlers = new Map<string, RequestHandler>([
    ["boom", () => {
      throw new Error("/secret/path leaked");
    }],
    ["refuse", () => {
      throw new BridgeError("No session is active.");
    }],
  ]);
  const [, pb] = peers(a, b, handlers);
  await assert.rejects(pb.request("nope"), { message: "Unknown bridge method: nope" });
  await assert.rejects(pb.request("toString"), { message: "Unknown bridge method: toString" }, "no prototype lookups");
  await assert.rejects(pb.request("boom"), { message: "The bridge request failed." });
  await assert.rejects(pb.request("refuse"), { message: "No session is active." });
});

test("requests time out, are limited in number, and fail when the connection closes", async (t) => {
  const [a, b] = await pair(t);
  const never = new Map<string, RequestHandler>([["wait", () => new Promise(() => {})]]);
  const [pa, pb] = peers(a, b, never, new Map(), 100);
  await assert.rejects(pb.request("wait"), { message: "The bridge did not answer in time." });
  const first = pb.request("wait", undefined, 10_000);
  const second = pb.request("wait", undefined, 10_000);
  await assert.rejects(pb.request("wait"), { message: "The bridge is busy." });
  pa.close();
  await assert.rejects(first, { message: "The bridge connection closed." });
  await assert.rejects(second, { message: "The bridge connection closed." });
  await closed(b);
  assert.equal(pb.open, false);
  await assert.rejects(pb.request("wait"), { message: "The bridge is not connected." });
});

test("a line over the limit, a line that is not JSON, or a rejected frame ends the connection", async (t) => {
  for (const bad of ["x".repeat(2000), "{not json", JSON.stringify({ t: "res" }), JSON.stringify({ t: "welcome", v: 99 })]) {
    const [a, b] = await pair(t);
    const frames: Frame[] = [];
    readFrames(b, 1024, parseServerFrame, (f) => frames.push(f));
    a.write(`${bad}\n`);
    await closed(b);
    assert.deepEqual(frames, []);
  }
});

test("frames split across chunks and several frames in one chunk", async (t) => {
  const [a, b] = await pair(t);
  const frames: Frame[] = [];
  readFrames(b, 1024, parseServerFrame, (f) => frames.push(f));
  const text = `${JSON.stringify({ t: "welcome", v: BRIDGE_PROTOCOL })}\n${JSON.stringify({ t: "evt", name: "e", data: [1] })}\n`;
  a.write(text.slice(0, 7));
  await new Promise((resolve) => setTimeout(resolve, 20));
  a.write(text.slice(7));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(frames, [
    { t: "welcome", v: BRIDGE_PROTOCOL },
    { t: "evt", name: "e", data: [1] },
  ]);
});

test("a second handshake frame on an open connection closes it", async (t) => {
  const [a, b] = await pair(t);
  const [, pb] = peers(a, b);
  writeFrame(a, { t: "welcome", v: BRIDGE_PROTOCOL });
  await closed(b);
  assert.equal(pb.open, false);
});
