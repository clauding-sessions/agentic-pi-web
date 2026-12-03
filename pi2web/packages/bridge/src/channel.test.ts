import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BridgeError, Peer } from "./channel.ts";

/** Two open peers on a fresh Unix socket. */
async function pair(t: TestContext, options: ConstructorParameters<typeof Peer>[1] = {}): Promise<{ a: Peer; b: Peer; rawA: Socket }> {
  const dir = mkdtempSync(join(tmpdir(), "p2w-ch-"));
  const path = join(dir, "s");
  let server: Server | undefined;
  const accepted = new Promise<Socket>((resolve) => {
    server = createServer(resolve);
    server.listen(path);
  });
  const rawA = connect(path);
  const b = new Peer(await accepted, options);
  const a = new Peer(rawA, options);
  a.open();
  b.open();
  t.after(() => {
    a.close();
    b.close();
    server?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { a, b, rawA };
}

test("requests go both ways and events arrive", async (t) => {
  const { a, b } = await pair(t);
  a.handle("add", (p) => (p as { x: number }).x + 1);
  b.handle("echo", (p) => ({ back: p }));
  assert.equal(await b.request("add", { x: 41 }), 42);
  assert.deepEqual(await a.request("echo", "hi"), { back: "hi" });
  const got = new Promise((resolve) => b.onEvent((name, data) => resolve([name, data])));
  a.notify("tick", { n: 1 });
  assert.deepEqual(await got, ["tick", { n: 1 }]);
});

test("unknown methods, handler errors and timeouts reject with a code and no internal text", async (t) => {
  const { a, b } = await pair(t);
  a.handle("boom", () => {
    throw new Error("secret internal detail");
  });
  a.handle("denied", () => {
    throw new BridgeError("denied", "Not allowed.");
  });
  a.handle("slow", () => new Promise(() => {}));
  await assert.rejects(b.request("nope"), { code: "unknown_method" });
  await assert.rejects(b.request("boom"), (error: BridgeError) => error.code === "failed" && !error.message.includes("secret"));
  await assert.rejects(b.request("denied"), { code: "denied", message: "Not allowed." });
  await assert.rejects(b.request("slow", undefined, 50), { code: "timeout" });
});

test("an answer larger than a frame is refused, the channel stays up", async (t) => {
  const { a, b } = await pair(t, { maxFrameBytes: 1024 });
  a.handle("big", () => "x".repeat(2048));
  a.handle("small", () => "ok");
  await assert.rejects(b.request("big"), { code: "too_large" });
  assert.equal(await b.request("small"), "ok");
});

test("an oversized record or broken JSON closes the channel and rejects what was open", async (t) => {
  const { a, b, rawA } = await pair(t, { maxFrameBytes: 1024 });
  a.handle("slow", () => new Promise(() => {}));
  const open = b.request("slow");
  rawA.write(`${"y".repeat(4096)}\n`);
  await assert.rejects(open, { code: "closed" });
  await b.closed;
  assert.equal(b.alive, false);

  const second = await pair(t);
  second.rawA.write("{not json\n");
  await second.b.closed;
  await assert.rejects(second.b.request("x"), { code: "closed" });
});

test("records that are not frames close the channel", async (t) => {
  for (const line of ["[1]", '"text"', '{"t":"res"}', '{"t":"req","id":"1","m":"x"}', "{}"]) {
    const { b, rawA } = await pair(t);
    rawA.write(`${line}\n`);
    await b.closed;
  }
});

test("before open(), the first frames wait for expect(); a silent peer times out", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-ch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "s");
  const server = createServer((socket) => {
    socket.write('{"t":"welcome","v":1}\n{"t":"evt","n":"later"}\n');
  });
  server.listen(path);
  t.after(() => server.close());
  const peer = new Peer(connect(path));
  t.after(() => peer.close());
  assert.deepEqual(await peer.expect(1_000), { t: "welcome", v: 1 });
  const later = new Promise((resolve) => peer.onEvent(resolve));
  peer.open();
  assert.equal(await later, "later");

  const silent = createServer(() => {});
  silent.listen(join(dir, "q"));
  t.after(() => silent.close());
  const waiting = new Peer(connect(join(dir, "q")));
  t.after(() => waiting.close());
  await assert.rejects(waiting.expect(50), { code: "timeout" });
  // Requests need an open channel.
  await assert.rejects(waiting.request("x"), { code: "closed" });
});

test("too many open requests are refused at once", async (t) => {
  const { a, b } = await pair(t, { maxPending: 2 });
  a.handle("slow", () => new Promise(() => {}));
  void b.request("slow").catch(() => {});
  void b.request("slow").catch(() => {});
  await assert.rejects(b.request("slow"), { code: "busy" });
});
