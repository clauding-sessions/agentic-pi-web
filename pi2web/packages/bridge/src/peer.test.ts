import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BridgeError, MAX_RECORD_BYTES, Peer, parseRecord } from "./peer.ts";

/** Two peers on a real Unix socket; closed after the test. */
async function pair(t: { after(fn: () => unknown): void }): Promise<{ a: Peer; b: Peer; raw: Socket }> {
  const dir = mkdtempSync(join(tmpdir(), "p2w-peer-"));
  const path = join(dir, "s.sock");
  const accepted = new Promise<Socket>((resolve) => {
    const server = createServer(resolve);
    server.listen(path);
    t.after(() => {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    });
  });
  const raw = connect(path);
  await new Promise((resolve) => raw.once("connect", resolve));
  const a = new Peer(raw);
  const b = new Peer(await accepted);
  t.after(() => {
    a.close();
    b.close();
  });
  return { a, b, raw };
}

test("records: only the three shapes pass, with safe ids and plain names", () => {
  assert.deepEqual(parseRecord('{"t":"req","id":1,"method":"ping"}'), { t: "req", id: 1, method: "ping", params: undefined });
  assert.deepEqual(parseRecord('{"t":"res","id":2,"error":"no"}'), { t: "res", id: 2, error: "no" });
  assert.deepEqual(parseRecord('{"t":"note","event":"session","data":1}'), { t: "note", event: "session", data: 1 });
  for (const bad of ["nope", "[]", "null", '{"t":"req","id":0,"method":"x"}', '{"t":"req","id":1.5,"method":"x"}', '{"t":"req","id":1,"method":"__proto__"}', '{"t":"req","id":1,"method":"A b"}', '{"t":"res","id":1,"error":3}', '{"t":"other","id":1}']) {
    assert.equal(parseRecord(bad), undefined, bad);
  }
});

test("both ends ask and answer; notes arrive in order", async (t) => {
  const { a, b } = await pair(t);
  b.handle("double", (n) => (n as number) * 2);
  a.handle("hello", async () => ({ ok: true }));
  const notes: unknown[] = [];
  const noted = new Promise<void>((resolve) =>
    b.onNote((event, data) => {
      notes.push([event, data]);
      if (notes.length === 2) resolve();
    }),
  );
  assert.equal(await a.request("double", 21), 42);
  assert.deepEqual(await b.request("hello"), { ok: true });
  a.notify("one", { x: 1 });
  a.notify("two");
  await noted;
  assert.deepEqual(notes, [["one", { x: 1 }], ["two", undefined]]);
});

test("errors: an unknown method, a BridgeError's text, and nothing of any other error", async (t) => {
  const { a, b } = await pair(t);
  b.handle("refuse", () => {
    throw new BridgeError("No, thanks.");
  });
  b.handle("crash", () => {
    throw new Error("/secret/path leaked");
  });
  await assert.rejects(a.request("missing"), { message: "Unknown method missing." });
  await assert.rejects(a.request("refuse"), { name: "BridgeError", message: "No, thanks." });
  await assert.rejects(a.request("crash"), { message: "failed" });
});

test("a request times out, and pending requests fail when the channel closes", async (t) => {
  const { a, b } = await pair(t);
  b.handle("never", () => new Promise(() => {}));
  await assert.rejects(a.request("never", undefined, { timeoutMs: 50 }), /in time/);
  const waiting = a.request("never", undefined, { timeoutMs: 0 });
  b.close();
  await assert.rejects(waiting, { message: "The bridge disconnected." });
  await assert.rejects(a.request("never"), { message: "The bridge is not connected." });
});

test("a malformed record or one over the size limit ends the channel (fail closed)", async (t) => {
  const first = await pair(t);
  const closed = new Promise<void>((resolve) => first.b.onClose(resolve));
  first.raw.write("not json\n");
  await closed;
  assert.equal(first.b.closed, true);

  const second = await pair(t);
  const closedToo = new Promise<void>((resolve) => second.b.onClose(resolve));
  const chunk = Buffer.alloc(1024 * 1024, 0x61);
  for (let sent = 0; sent <= MAX_RECORD_BYTES && !second.raw.destroyed; sent += chunk.length) second.raw.write(chunk);
  await closedToo;
  assert.equal(second.b.closed, true);
});

test("an answer too large to send becomes an error instead", async (t) => {
  const { a, b } = await pair(t);
  b.handle("huge", () => "x".repeat(MAX_RECORD_BYTES));
  await assert.rejects(a.request("huge"), { message: "The answer is too large." });
  assert.equal(b.closed, false);
});
