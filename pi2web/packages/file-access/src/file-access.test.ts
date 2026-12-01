// The package's rules on their own: the allow-list check, text chunks, ranges,
// upload paths. Ported from Pi Web's file-access, path-security, text-preview,
// text-preview-utf16 and file-upload tests; the routes' tests are in modules/files.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TEXT_PREVIEW_MAX_BYTES } from "@pi2web/shared/file-types";
import { FileRoots, hasParentSegment, isWithin, parseRange, readTextPreviewChunk, validateUploadPaths, isGitName } from "./index.ts";

function temp(t: { after(fn: () => void): void }): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "p2w-fa-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("locate: inside a root by real path, never through a link out or a `..`", async (t) => {
  const dir = temp(t);
  const root = join(dir, "root");
  const other = join(dir, "other");
  mkdirSync(join(root, "sub"), { recursive: true });
  mkdirSync(other);
  symlinkSync(other, join(root, "out"));
  symlinkSync(join(root, "sub"), join(dir, "into-root"));
  const roots = new FileRoots(async () => [root]);
  assert.equal(await roots.locate(join(root, "sub", "new.txt")), join(root, "sub", "new.txt"), "a file not there yet, placed by its folder");
  assert.equal(await roots.locate(join(root, "out", "x")), undefined, "a link out of the root");
  assert.equal(await roots.locate(`${root}/out/../sub`), undefined, "`..` is refused before anything resolves");
  assert.equal(await roots.locate(join(dir, "into-root")), join(root, "sub"), "a link into the root reads as its real path");
  assert.equal(await roots.locate("relative/path"), undefined);
  roots.allow(other);
  assert.equal(await roots.locate(join(root, "out", "x")), join(other, "x"), "once its target is allowed");
  assert.deepEqual(await new FileRoots(async () => [join(dir, "gone")]).realRoots(), [], "a root that is gone is left out");
});

test("path rules", () => {
  assert.equal(hasParentSegment("/a/../b"), true);
  assert.equal(hasParentSegment("/a/..b/c"), false);
  assert.equal(isWithin("/a/b", "/a"), true);
  assert.equal(isWithin("/a", "/a"), true);
  assert.equal(isWithin("/ab", "/a"), false);
  assert.equal(isWithin("/a/..b", "/a"), true);
});

test("text chunks never split a UTF-8 character and continue where they stopped", async (t) => {
  const dir = temp(t);
  const path = join(dir, "big.txt");
  const text = "é".repeat(TEXT_PREVIEW_MAX_BYTES);
  writeFileSync(path, text);
  const size = Buffer.byteLength(text);
  let offset = 0;
  let joined = "";
  for (let guard = 0; guard < 10; guard++) {
    const chunk = await readTextPreviewChunk(path, size, offset);
    joined += chunk.content;
    if (!chunk.truncated) break;
    assert.ok(chunk.nextOffset > offset, "always moves on");
    offset = chunk.nextOffset;
  }
  assert.equal(joined, text);
});

test("UTF-16 with its byte order mark stays text, pairs kept whole", async (t) => {
  const dir = temp(t);
  for (const [name, bom, encode] of [
    ["le", [0xff, 0xfe], (s: string) => Buffer.from(s, "utf16le")],
    ["be", [0xfe, 0xff], (s: string) => Buffer.from(s, "utf16le").swap16()],
  ] as const) {
    const text = "a😀".repeat(TEXT_PREVIEW_MAX_BYTES / 3);
    const bytes = Buffer.concat([Buffer.from(bom), encode(text)]);
    const path = join(dir, `${name}.txt`);
    writeFileSync(path, bytes);
    let offset = 0;
    let joined = "";
    for (let guard = 0; guard < 10; guard++) {
      const chunk = await readTextPreviewChunk(path, bytes.length, offset);
      assert.equal(chunk.binary, false);
      joined += chunk.content;
      if (!chunk.truncated) break;
      offset = chunk.nextOffset;
    }
    assert.equal(joined, text, name);
  }
});

test("a NUL early makes a file binary; late, or after Load more, it stays text", async (t) => {
  const dir = temp(t);
  writeFileSync(join(dir, "early"), Buffer.from([65, 0, 66]));
  writeFileSync(join(dir, "late"), Buffer.concat([Buffer.alloc(9000, 65), Buffer.from([0])]));
  assert.equal((await readTextPreviewChunk(join(dir, "early"), 3, 0)).binary, true);
  assert.equal((await readTextPreviewChunk(join(dir, "late"), 9001, 0)).binary, false);
  assert.equal((await readTextPreviewChunk(join(dir, "early"), 3, 1)).binary, false);
});

test("ranges", () => {
  assert.equal(parseRange(undefined, 10), undefined);
  assert.deepEqual(parseRange("bytes=0-", 10), { start: 0, end: 9 });
  assert.deepEqual(parseRange("bytes=5-100", 10), { start: 5, end: 9 });
  assert.deepEqual(parseRange("bytes=-4", 10), { start: 6, end: 9 });
  assert.deepEqual(parseRange("bytes=-40", 10), { start: 0, end: 9 });
  for (const bad of ["bytes=10-", "bytes=5-2", "bytes=-", "items=0-1", "bytes=0-1,3-4"]) assert.equal(parseRange(bad, 10), "unsatisfiable", bad);
});

test("upload paths", () => {
  assert.equal(validateUploadPaths(["a.txt", "dir/b.txt", "dir/sub/c"]), null);
  assert.match(validateUploadPaths([]) ?? "", /No files/);
  assert.match(validateUploadPaths(["/etc/x"]) ?? "", /relative/);
  assert.match(validateUploadPaths(["a\\b"]) ?? "", /relative/);
  assert.match(validateUploadPaths(["a//b"]) ?? "", /Invalid file name/);
  assert.match(validateUploadPaths(["a/../b"]) ?? "", /Invalid file name/);
  assert.match(validateUploadPaths(["x/.Git/config"]) ?? "", /\.git/);
  assert.match(validateUploadPaths(["a", "a"]) ?? "", /Duplicate/);
  assert.match(validateUploadPaths(["a", "a/b"]) ?? "", /both a file and a folder/);
  assert.equal(isGitName(".git. "), true);
  assert.equal(isGitName(".gitignore"), false);
});
