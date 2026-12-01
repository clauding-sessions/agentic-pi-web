import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspectUploadTargets, invalidNameError, isGitName, prepareUploadDestination, replaceFile, UploadPathError, validateUploadPaths } from "./upload.ts";
import { walkFiles } from "./file-index.ts";

function dir(t: { after(fn: () => unknown): void }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-upload-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

test("names: no empty, dot, path, NUL; .git in any case and with trailing dots", () => {
  for (const bad of ["", ".", "..", "a/b", "a\0b", "x".repeat(256)]) assert.notEqual(invalidNameError(bad), null, bad);
  assert.equal(invalidNameError("ok name.txt"), null);
  for (const name of [".git", ".GIT", ".git.", ".git "]) assert.ok(isGitName(name), name);
  assert.equal(isGitName(".github"), false);
});

test("upload paths: relative, no dot segments, no .git, no duplicates, no file that is also a folder", () => {
  assert.equal(validateUploadPaths(["a.txt", "dir/b.txt"]), null);
  assert.match(validateUploadPaths([]) ?? "", /No files/);
  for (const bad of ["/abs", "a\\b", "a//b", "a/./b", "a/../b", ".git/x", "x/.GIT/y"]) assert.notEqual(validateUploadPaths([bad]), null, bad);
  assert.match(validateUploadPaths(["a", "a"]) ?? "", /Duplicate/);
  assert.match(validateUploadPaths(["a", "a/b"]) ?? "", /both a file and a folder/);
});

test("conflicts are found without following links on the way; folders and links are not replaceable", (t) => {
  const base = dir(t);
  mkdirSync(join(base, "outside"));
  writeFileSync(join(base, "outside/x.txt"), "o");
  const root = join(base, "root");
  mkdirSync(join(root, "sub"), { recursive: true });
  writeFileSync(join(root, "sub/a.txt"), "a");
  symlinkSync(join(base, "outside"), join(root, "link"));
  assert.deepEqual(inspectUploadTargets(root, ["sub/a.txt", "sub/new.txt", "link/x.txt", "link", "sub"]), {
    conflicts: ["sub/a.txt", "link", "sub"],
    nonReplaceable: ["link", "sub"],
  });
});

test("an upload's folders are made one segment at a time; a file or link on the way is refused", (t) => {
  const base = dir(t);
  mkdirSync(join(base, "outside"));
  writeFileSync(join(base, "file"), "f");
  symlinkSync(join(base, "outside"), join(base, "link"));
  assert.equal(prepareUploadDestination(base, "new/deeper/x.txt"), join(base, "new/deeper/x.txt"));
  assert.throws(() => prepareUploadDestination(base, "link/x.txt"), UploadPathError);
  assert.throws(() => prepareUploadDestination(base, "file/x.txt"), UploadPathError);
});

test("a replacement never goes through a link", async (t) => {
  const base = dir(t);
  writeFileSync(join(base, "target"), "keep");
  symlinkSync(join(base, "target"), join(base, "link"));
  await assert.rejects(replaceFile(join(base, "link"), new Uint8Array([1])), UploadPathError);
  assert.equal(readFileSync(join(base, "target"), "utf8"), "keep");
});

test("the @ walk leaves out the name list and does not follow links", async (t) => {
  const base = dir(t);
  mkdirSync(join(base, "src/deep"), { recursive: true });
  writeFileSync(join(base, "src/deep/a.ts"), "");
  mkdirSync(join(base, "node_modules/x"), { recursive: true });
  writeFileSync(join(base, "node_modules/x/i.js"), "");
  symlinkSync("/", join(base, "root-link"));
  assert.deepEqual(await walkFiles(base), { files: ["src/deep/a.ts"], hardTruncated: false });
});
