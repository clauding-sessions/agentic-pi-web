import assert from "node:assert/strict";
import { test } from "node:test";
import { Inbox, Outbox, SequenceError } from "./index.ts";

test("the outbox numbers from 1 and continues a stream", () => {
  const fresh = new Outbox<string>({ maxBytes: 100 });
  assert.equal(fresh.append("a", 1), 1);
  assert.equal(fresh.append("b", 1), 2);
  const continued = new Outbox<string>({ maxBytes: 100, sent: 41 });
  assert.equal(continued.append("c", 1), 42);
  assert.equal(continued.sent, 42);
});

test("acknowledged frames leave the buffer; an ack for an unsent frame is an error", () => {
  const out = new Outbox<string>({ maxBytes: 100 });
  for (const item of ["a", "b", "c"]) out.append(item, 10);
  out.ack(2);
  assert.equal(out.bufferedBytes, 10);
  assert.deepEqual(out.replay(2), { resyncTo: null, items: [{ seq: 3, item: "c" }] });
  assert.throws(() => out.ack(4), (error: unknown) => error instanceof SequenceError && error.code === "ack_unsent");
  out.ack(1);
  assert.equal(out.bufferedBytes, 10);
});

test("a reconnect resends exactly what the receiver missed, and the receiver drops resends", () => {
  const out = new Outbox<string>({ maxBytes: 1000 });
  const inbox = new Inbox();
  const delivered: string[] = [];
  const deliver = (seq: number, item: string) => {
    if (inbox.accept(seq)) delivered.push(item);
  };
  for (const item of ["a", "b", "c", "d", "e"]) {
    const seq = out.append(item, 1);
    if (seq <= 3) deliver(seq, item); // the connection drops after frame 3
  }
  const replay = out.replay(inbox.received);
  assert.equal(replay.resyncTo, null);
  assert.deepEqual(replay.items.map((i) => i.seq), [4, 5]);
  for (const { seq, item } of replay.items) deliver(seq, item);
  // A frame resent twice (the ack was lost) is dropped.
  deliver(5, "e");
  assert.deepEqual(delivered, ["a", "b", "c", "d", "e"]);
  assert.equal(inbox.received, 5);
});

test("a receiver that reports more than was sent is an error", () => {
  const out = new Outbox<string>({ maxBytes: 10 });
  out.append("a", 1);
  assert.throws(() => out.replay(2), { code: "received_unsent" });
});

test("over the replay limit the oldest frames go, and the replay starts with a resync", () => {
  const out = new Outbox<string>({ maxBytes: 25 });
  for (const item of ["a", "b", "c", "d"]) out.append(item, 10);
  assert.equal(out.bufferedBytes, 20);
  const replay = out.replay(0);
  assert.equal(replay.resyncTo, 3);
  assert.deepEqual(replay.items.map((i) => i.seq), [3, 4]);

  const inbox = new Inbox();
  inbox.resync(replay.resyncTo!);
  for (const { seq } of replay.items) assert.ok(inbox.accept(seq));
  assert.equal(inbox.received, 4);
});

test("the newest frame stays even when it alone is over the limit", () => {
  const out = new Outbox<string>({ maxBytes: 5 });
  out.append("a", 3);
  out.append("big", 50);
  assert.deepEqual(out.replay(0), { resyncTo: 2, items: [{ seq: 2, item: "big" }] });
});

test("everything acknowledged and nothing new: no resync, nothing to send", () => {
  const out = new Outbox<string>({ maxBytes: 5, sent: 10 });
  assert.deepEqual(out.replay(10), { resyncTo: null, items: [] });
  const evicted = new Outbox<string>({ maxBytes: 1 });
  evicted.append("a", 1);
  evicted.append("b", 1);
  assert.deepEqual(evicted.replay(2), { resyncTo: null, items: [] });
});

test("the inbox refuses a gap and a backward resync", () => {
  const inbox = new Inbox(3);
  assert.equal(inbox.accept(2), false);
  assert.throws(() => inbox.accept(5), (error: unknown) => error instanceof SequenceError && error.code === "gap");
  assert.throws(() => inbox.resync(4), { code: "resync_backwards" });
  assert.throws(() => inbox.resync(2), { code: "resync_backwards" });
  inbox.resync(10);
  assert.equal(inbox.received, 9);
  assert.ok(inbox.accept(10));
});

test("many small frames: dropping the oldest stays linear", () => {
  const out = new Outbox<number>({ maxBytes: 1000 });
  const started = performance.now();
  for (let i = 0; i < 200_000; i++) out.append(i, 1);
  assert.ok(performance.now() - started < 2000);
  const replay = out.replay(out.sent - 1000);
  assert.equal(replay.resyncTo, null);
  assert.equal(replay.items.length, 1000);
  assert.equal(replay.items[0]!.seq, out.sent - 999);
});
