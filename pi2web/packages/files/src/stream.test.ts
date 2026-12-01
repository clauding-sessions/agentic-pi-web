import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import type { ReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileBodyStream, parseRange } from "./stream.ts";

test("ranges: one bound at least, suffix and open ranges, nothing past the end", () => {
  assert.equal(parseRange(undefined, 6), undefined);
  assert.equal(parseRange("bytes=-", 6), "invalid");
  assert.equal(parseRange("bytes=6-", 6), "invalid");
  assert.equal(parseRange("bytes=3-1", 6), "invalid");
  assert.equal(parseRange("bytes=0-1,3-4", 6), "invalid");
  assert.deepEqual(parseRange("bytes=-2", 6), { start: 4, end: 5 });
  assert.deepEqual(parseRange("bytes=-99", 6), { start: 0, end: 5 });
  assert.deepEqual(parseRange("bytes=2-", 6), { start: 2, end: 5 });
  assert.deepEqual(parseRange("bytes=1-99", 6), { start: 1, end: 5 });
});

test("a body is read from disk only as fast as the client takes it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-stream-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const size = 16 * 1024 * 1024;
  writeFileSync(join(dir, "big.bin"), Buffer.alloc(size, 1));
  const handle = await open(join(dir, "big.bin"));
  let source: ReadStream | undefined;
  const create = handle.createReadStream.bind(handle);
  handle.createReadStream = (options) => (source = create(options));
  const body = fileBodyStream(handle);
  // A client that has not read a byte yet: the file must not pile up in memory.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const readSoFar = source?.bytesRead ?? 0;
  await body.cancel();
  assert.ok(readSoFar < size / 4, `read ${readSoFar} of ${size} bytes for a client that read none`);
});

test("a range is streamed as asked", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-stream-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "f"), "abcdef");
  const body = fileBodyStream(await open(join(dir, "f")), { start: 1, end: 3 });
  assert.equal(await new Response(body).text(), "bcd");
});
