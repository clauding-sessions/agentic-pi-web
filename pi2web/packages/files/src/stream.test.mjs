// From Pi Web's backpressure-route.test.mjs, against the stream itself; and the
// open that refuses links and anything but a regular file.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileBodyStream, openRegularFile } from "./stream.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "p2w-stream-"));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function countingReads(file) {
  const read = file.handle.read.bind(file.handle);
  const counter = { bytes: 0 };
  file.handle.read = async (...args) => {
    const result = await read(...args);
    counter.bytes += result.bytesRead;
    return result;
  };
  return counter;
}

test("a download is read from disk only as fast as the client takes it", async () => {
  const size = 16 * 1024 * 1024;
  const filePath = path.join(root, "big.bin");
  fs.writeFileSync(filePath, Buffer.alloc(size, 1));
  const file = await openRegularFile(filePath);
  const counter = countingReads(file);
  const stream = fileBodyStream(file);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(counter.bytes < size / 4, `read ${counter.bytes} of ${size} bytes for a client that read none`);
  await stream.cancel();
});

test("a client that keeps reading receives the whole file, or the range it asked for", async () => {
  const filePath = path.join(root, "whole.bin");
  const bytes = Buffer.alloc(5 * 1024 * 1024 + 123, 7);
  bytes[100] = 42;
  fs.writeFileSync(filePath, bytes);
  const whole = Buffer.from(await new Response(fileBodyStream(await openRegularFile(filePath))).arrayBuffer());
  assert.ok(whole.equals(bytes));
  const part = Buffer.from(await new Response(fileBodyStream(await openRegularFile(filePath), { start: 99, end: 101 })).arrayBuffer());
  assert.deepEqual([...part], [7, 42, 7]);
});

test("opens only a regular file, never through a link at the end", async () => {
  fs.writeFileSync(path.join(root, "plain.txt"), "x");
  fs.symlinkSync(path.join(root, "plain.txt"), path.join(root, "link.txt"));
  fs.mkdirSync(path.join(root, "folder"));
  const plain = await openRegularFile(path.join(root, "plain.txt"));
  assert.equal(plain.stat.size, 1);
  await plain.handle.close();
  assert.equal(await openRegularFile(path.join(root, "link.txt")), undefined);
  assert.equal(await openRegularFile(path.join(root, "folder")), undefined);
  assert.equal(await openRegularFile(path.join(root, "missing")), undefined);
});
