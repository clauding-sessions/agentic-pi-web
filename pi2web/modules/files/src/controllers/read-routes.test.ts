/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EXT_TO_LANGUAGE } from "@pi2web/files";
import { minimalDocx } from "@pi2web/files/testing";
import { filesApp, filesUrl } from "../test-support.ts";

const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;

test("lists a folder: folders first, the name list hidden, `hidden=1` shows it with the reason, never .git", async (t) => {
  const { root, call, write } = await filesApp(t);
  write(join(root, "src/main.ts"));
  write(join(root, "node_modules/pkg/index.js"));
  write(join(root, ".git/HEAD"), "ref");
  write(join(root, "README.md"), "# hi");
  const plain = await json(call(filesUrl(root, "type=list")));
  assert.equal(plain.path, root);
  assert.deepEqual(plain.entries.map((e: any) => e.name), ["src", "README.md"]);
  const all = await json(call(filesUrl(root, "type=list&hidden=1")));
  assert.deepEqual(all.entries.map((e: any) => [e.name, e.hidden]), [["node_modules", "excluded"], ["src", undefined], ["README.md", undefined]]);
});

test("a folder outside the roots is not listed; a missing one inside is 404", async (t) => {
  const { base, root, call } = await filesApp(t);
  mkdirSync(join(base, "elsewhere"));
  assert.equal((await call(filesUrl(join(base, "elsewhere"), "type=list"))).status, 403);
  assert.equal((await call(filesUrl("/", "type=list"))).status, 403);
  assert.equal((await call(filesUrl(join(root, "gone"), "type=list"))).status, 404);
});

test("reads text in chunks with its language; a binary file answers binary, never its bytes", async (t) => {
  const { root, call, write } = await filesApp(t);
  write(join(root, "a.tsx"), "export const x = <b/>;\n");
  const read = await json(call(filesUrl(join(root, "a.tsx"), "type=read")));
  assert.equal(read.content, "export const x = <b/>;\n");
  assert.equal(read.language, "tsx");
  assert.equal(read.truncated, false);
  assert.equal(read.binary, false);
  assert.equal(typeof read.mtime, "string");
  write(join(root, "blob.dat"), Buffer.from([1, 0, 2, 3]));
  const binary = await json(call(filesUrl(join(root, "blob.dat"), "type=read")));
  assert.equal(binary.binary, true);
  assert.equal(binary.content, "");
  assert.equal((await call(filesUrl(join(root, "a.tsx"), "type=read&offset=999"))).status, 400);
  assert.equal((await call(filesUrl(join(root, "a.tsx"), "type=read&offset=-1"))).status, 400);
});

test("every language a source file gets is HTML's, Markdown's, a Prism grammar's or text", () => {
  // The source view hands them to Prism (refractor/all) as they are.
  const plain = new Set(["text", "pdf", "word"]);
  for (const language of Object.values(EXT_TO_LANGUAGE)) {
    assert.match(language, /^[a-z]+$/);
    if (plain.has(language)) continue;
    assert.notEqual(language, "");
  }
  assert.equal(EXT_TO_LANGUAGE.vue, "markup", "only HTML and Markdown open a Preview");
  assert.equal(EXT_TO_LANGUAGE.m, undefined, ".m stays plain: Objective-C and MATLAB share it");
});

test("a single file outside the roots is readable by path (a chat link), its folder is not listed", async (t) => {
  const { base, call, write } = await filesApp(t);
  const log = write(join(base, "tmp/run.log"), "done\n");
  assert.equal((await json(call(filesUrl(log, "type=read")))).content, "done\n");
  assert.equal((await call(filesUrl(join(base, "tmp"), "type=list"))).status, 403);
});

test("a path with an encoded slash or `..` in a segment is refused", async (t) => {
  const { root, call, write } = await filesApp(t);
  write(join(root, "a.txt"), "a");
  const encoded = `/api/files/${root.split("/").filter(Boolean).join("/")}/x%2F..%2Fa.txt?type=read`;
  assert.equal((await call(encoded)).status, 403);
  assert.equal((await call(`/api/files/${root.slice(1)}/%2E%2E/a.txt?type=read`)).status, 404, "URL parsing drops the dots: the file is not there");
});

test("media stream with ranges and nosniff; SVG may run nothing; files may be framed by the app only", async (t) => {
  const { root, raw, write } = await filesApp(t);
  write(join(root, "clip.mp4"), "abcdef");
  const full = await raw(filesUrl(join(root, "clip.mp4"), "type=read"));
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("content-type"), "video/mp4");
  assert.equal(full.headers.get("x-content-type-options"), "nosniff");
  assert.equal(full.headers.get("content-security-policy"), "frame-ancestors 'self'");
  assert.equal(await full.text(), "abcdef");
  for (const [range, body] of [["bytes=-2", "ef"], ["bytes=2-", "cdef"], ["bytes=1-3", "bcd"]] as const) {
    const part = await raw(filesUrl(join(root, "clip.mp4"), "type=read"), { headers: { range } });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), body);
  }
  const invalid = await raw(filesUrl(join(root, "clip.mp4"), "type=download"), { headers: { range: "bytes=-" } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("content-range"), "bytes */6");

  write(join(root, "x.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const svg = await raw(filesUrl(join(root, "x.svg"), "type=read"));
  assert.equal(svg.headers.get("content-type"), "image/svg+xml");
  assert.match(svg.headers.get("content-security-policy") ?? "", /^default-src 'none';.*frame-ancestors 'self'$/);
  await svg.body?.cancel();

  const download = await raw(filesUrl(join(root, "clip.mp4"), "type=download"));
  assert.match(download.headers.get("content-disposition") ?? "", /^attachment; filename="clip.mp4"/);
  await download.body?.cancel();
});

test("a client that keeps reading receives the whole file", async (t) => {
  // That a slow client is not run ahead of: fileBodyStream's own test (packages/files).
  const { root, raw, write } = await filesApp(t);
  const whole = Buffer.alloc(5 * 1024 * 1024 + 123, 7);
  write(join(root, "whole.bin"), whole);
  const body = Buffer.from(await (await raw(filesUrl(join(root, "whole.bin"), "type=download"))).arrayBuffer());
  assert.ok(body.equals(whole));
});

test("meta names size, time, language, type and preview kind", async (t) => {
  const { root, call, write } = await filesApp(t);
  write(join(root, "doc.pdf"), "%PDF-1.4");
  const meta = await json(call(filesUrl(join(root, "doc.pdf"), "type=meta")));
  assert.equal(meta.size, 8);
  assert.equal(meta.mime, "application/pdf");
  assert.equal(meta.previewKind, "pdf");
  assert.equal(meta.language, "pdf");
  assert.equal((await call(filesUrl(root, "type=meta"))).status, 400, "a folder is not a file");
  assert.equal((await call(filesUrl(join(root, "none.txt"), "type=meta"))).status, 404);
});

test("the DOCX preview is the document as HTML that may run and load nothing", async (t) => {
  const { root, raw, write } = await filesApp(t);
  write(join(root, "letter.docx"), minimalDocx("Hello &lt;script&gt;"));
  const preview = await raw(filesUrl(join(root, "letter.docx"), "type=preview"));
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(preview.headers.get("content-security-policy") ?? "", /^default-src 'none';/);
  const html = await preview.text();
  assert.match(html, /<p>Hello &lt;script&gt;<\/p>/);
  assert.match(html, /<div class="file-title">letter.docx<\/div>/);
  write(join(root, "broken.docx"), "not a zip");
  assert.equal((await raw(filesUrl(join(root, "broken.docx"), "type=preview"))).status, 400);
  assert.equal((await raw(filesUrl(join(root, "a.txt"), "type=preview"))).status, 404);
});

test("a named pipe is refused without hanging the request", async (t) => {
  const { root, call } = await filesApp(t);
  const { execFileSync } = await import("node:child_process");
  execFileSync("mkfifo", [join(root, "pipe")]);
  assert.equal((await call(filesUrl(join(root, "pipe"), "type=read"))).status, 400);
});

test("a watch sends connected, then a change when the file is written, replaced or deleted", async (t) => {
  const { root, raw, write } = await filesApp(t);
  const file = write(join(root, "live.txt"), "one");
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await raw(filesUrl(file, "type=watch&holder=p1"), { signal: controller.signal });
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  const until = async (pattern: RegExp) => {
    while (!pattern.test(text)) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`stream ended before ${pattern}`);
      text += value;
    }
  };
  await until(/event: connected\ndata: \{"filePath":/);
  writeFileSync(file, "two, longer");
  await until(/event: change\ndata: \{"mtime":"[^"]+","size":11\}/);
  unlinkSync(file);
  await until(/"size":0\}/);
  await reader.cancel();
});

test("a watch on a file in a missing folder is 404; on a folder, 400", async (t) => {
  const { root, call } = await filesApp(t);
  assert.equal((await call(filesUrl(join(root, "no/such.txt"), "type=watch"))).status, 404);
  assert.equal((await call(filesUrl(root, "type=watch"))).status, 400);
});

test("a link that leaves the roots is listed with its target and is not browsable", async (t) => {
  const { base, root, call, write } = await filesApp(t);
  write(join(base, "outside/secret.txt"), "s");
  symlinkSync(join(base, "outside"), join(root, "out"));
  mkdirSync(join(root, "inner"));
  symlinkSync(join(root, "inner"), join(root, "in"));
  const listed = await json(call(filesUrl(root, "type=list")));
  const out = listed.entries.find((e: any) => e.name === "out");
  assert.equal(out.outsideLinkTarget, join(base, "outside"));
  assert.equal(out.outsideLinkEncloses, undefined);
  assert.equal(listed.entries.find((e: any) => e.name === "in").outsideLinkTarget, undefined);
  assert.equal((await call(filesUrl(join(root, "out"), "type=list"))).status, 403);
  assert.equal((await call(filesUrl(join(root, "in"), "type=list"))).status, 200);
  symlinkSync(base, join(root, "up"));
  const up = (await json(call(filesUrl(root, "type=list")))).entries.find((e: any) => e.name === "up");
  assert.equal(up.outsideLinkEncloses, true, "a link to a parent of the project asks first");
  symlinkSync(join(base, "nowhere"), join(root, "dangling"));
  const names = (await json(call(filesUrl(root, "type=list")))).entries.map((e: any) => e.name);
  assert.ok(!names.includes("dangling"), "a dangling link is left out");
});

test("the @ index lists the project's files; a search ranks the whole listing", async (t) => {
  const { base, root, call, write } = await filesApp(t);
  write(join(root, "src/deep/needle.ts"));
  write(join(root, "README.md"));
  write(join(root, "node_modules/x/index.js"));
  const index = await json(call(`/api/file-index?cwd=${encodeURIComponent(root)}`));
  assert.deepEqual(index.files.sort(), ["README.md", "src/deep/needle.ts"]);
  assert.equal(index.truncated, false);
  const search = await json(call(`/api/file-index?cwd=${encodeURIComponent(root)}&q=needle`));
  assert.equal(search.matches[0].path, "src/deep/needle.ts");
  assert.equal((await call(`/api/file-index?cwd=${encodeURIComponent(base)}`)).status, 403);
  assert.equal((await call("/api/file-index?cwd=relative")).status, 400);
});

test("in a Git work tree the repository decides: a tracked build/ is listed, an ignored dist/ hidden", async (t) => {
  const { root, call, write } = await filesApp(t);
  const { execFileSync } = await import("node:child_process");
  write(join(root, ".gitignore"), "dist/\n");
  write(join(root, "build/index.js"));
  write(join(root, "dist/bundle.js"), "bundle");
  write(join(root, "src/main.ts"));
  execFileSync("git", ["-C", root, "init", "-q"]);
  execFileSync("git", ["-C", root, "add", ".gitignore", "build", "src"]);
  assert.deepEqual((await json(call(filesUrl(root, "type=list")))).entries.map((e: any) => e.name), ["build", "src", ".gitignore"]);
  const all = await json(call(filesUrl(root, "type=list&hidden=1")));
  assert.equal(all.entries.find((e: any) => e.name === "dist").hidden, "ignored");
  // Visibility only: an ignored file is still readable by its path.
  assert.equal((await json(call(filesUrl(join(root, "dist/bundle.js"), "type=read")))).content, "bundle");
});

test("the @ index of a Git work tree lists a file in a merge conflict once, and what git ignores not at all", async (t) => {
  const { root, call, write } = await filesApp(t);
  const { execFileSync } = await import("node:child_process");
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { stdio: "ignore" });
  git("init", "-q", "-b", "main");
  write(join(root, ".gitignore"), "secret.log\n");
  write(join(root, "secret.log"), "x");
  write(join(root, "c.txt"), "base\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("checkout", "-qb", "other");
  write(join(root, "c.txt"), "other\n");
  git("commit", "-qam", "other");
  git("checkout", "-q", "main");
  write(join(root, "c.txt"), "main\n");
  git("commit", "-qam", "main");
  try {
    git("merge", "other");
  } catch {
    // The conflict is the point.
  }
  const index = await json(call(`/api/file-index?cwd=${encodeURIComponent(root)}`));
  assert.deepEqual(index.files.sort(), [".gitignore", "c.txt"]);
});
