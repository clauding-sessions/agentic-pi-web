import assert from "node:assert/strict";
import { test } from "node:test";
import { FrameDecoder, FrameError, LIMITS, encodeFrame } from "./index.ts";

test("frames round-trip, one by one and several in a chunk", () => {
  const decoder = new FrameDecoder(1024);
  const a = encodeFrame({ type: "ping", nonce: "a" }, 1024);
  const b = encodeFrame({ type: "pong", nonce: "ü€ " }, 1024);
  assert.deepEqual(decoder.push(a).map((f) => JSON.parse(f)), [{ type: "ping", nonce: "a" }]);
  assert.deepEqual(decoder.push(Buffer.concat([a, b])).map((f) => JSON.parse(f)), [
    { type: "ping", nonce: "a" },
    { type: "pong", nonce: "ü€ " },
  ]);
  assert.equal(decoder.pendingBytes, 0);
});

test("a frame split byte by byte, inside the header and inside a UTF-8 sequence, comes out whole", () => {
  const decoder = new FrameDecoder(1024);
  const bytes = Buffer.concat([encodeFrame({ text: "äöü€" }, 1024), encodeFrame({ n: 2 }, 1024)]);
  const frames: string[] = [];
  for (let i = 0; i < bytes.length; i++) frames.push(...decoder.push(bytes.subarray(i, i + 1)));
  assert.deepEqual(frames.map((f) => JSON.parse(f)), [{ text: "äöü€" }, { n: 2 }]);
  assert.equal(decoder.pendingBytes, 0);
});

test("a length over the limit is refused from the header, before the body arrives", () => {
  const decoder = new FrameDecoder(LIMITS.handshakeFrameBytes);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(LIMITS.handshakeFrameBytes + 1, 0);
  assert.throws(() => decoder.push(header), (error: unknown) => error instanceof FrameError && error.code === "too_large");
  const huge = Buffer.alloc(4);
  huge.writeUInt32BE(0xffff_ffff, 0);
  assert.throws(() => new FrameDecoder(1024).push(huge), { name: "FrameError", code: "too_large" });
});

test("the limit can rise after the handshake", () => {
  const decoder = new FrameDecoder(64);
  const big = encodeFrame({ data: "x".repeat(200) }, 1024);
  assert.throws(() => decoder.push(big), { code: "too_large" });
  const next = new FrameDecoder(64);
  assert.deepEqual(next.push(encodeFrame({ type: "welcome" }, 64)).length, 1);
  next.maxBytes = 1024;
  assert.equal(next.push(big).length, 1);
});

test("an empty frame and invalid UTF-8 are refused", () => {
  assert.throws(() => new FrameDecoder(64).push(Buffer.alloc(4)), { code: "empty" });
  const bad = Buffer.from([0, 0, 0, 2, 0xc3, 0x28]);
  assert.throws(() => new FrameDecoder(64).push(bad), { code: "utf8" });
});

test("the encoder refuses a message over the limit", () => {
  assert.throws(() => encodeFrame({ data: "x".repeat(100) }, 50), { name: "FrameError", code: "too_large" });
  const exact = encodeFrame({ a: 1 }, 7);
  assert.equal(exact.readUInt32BE(0), 7);
});

test("one byte short of a frame leaves it pending", () => {
  const decoder = new FrameDecoder(1024);
  const frame = encodeFrame({ type: "ping", nonce: "a" }, 1024);
  assert.deepEqual(decoder.push(frame.subarray(0, frame.length - 1)), []);
  assert.equal(decoder.pendingBytes, frame.length - 1);
  assert.equal(decoder.push(frame.subarray(frame.length - 1)).length, 1);
});
