/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// GET /api/files: listing, reading, the allow-list and its exceptions.
// Ported from Pi Web's list-, language-, range-, stream- and linked-directory route tests.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { docx, filesUrl, fixture } from "./test-support.ts";

const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;

test("a folder lists folders first, hides the name list and .git, and shows them with hidden=1", async (t) => {
  const f = fixture(t);
  for (const dir of ["src", "node_modules", ".git"]) mkdirSync(join(f.project, dir));
  writeFileSync(join(f.project, "b.txt"), "b");
  writeFileSync(join(f.project, "a.txt"), "a");
  writeFileSync(join(f.project, ".DS_Store"), "");
  const plain = await json(f.call(filesUrl(f.project)));
  assert.equal(plain.path, f.project);
  assert.deepEqual(plain.entries.map((e: any) => [e.name, e.isDir]), [["src", true], ["a.txt", false], ["b.txt", false]]);
  const all = await json(f.call(filesUrl(f.project, "hidden=1")));
  assert.deepEqual(all.entries.map((e: any) => [e.name, e.hidden ?? null]), [["node_modules", "excluded"], ["src", null], ["a.txt", null], ["b.txt", null]]);
});

test("only allowed folders: outside, `..` and an encoded slash are refused", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.outside, "secret.txt"), "s");
  for (const url of [
    filesUrl(f.outside),
    filesUrl(join(f.outside, "secret.txt"), "type=read"),
    `${filesUrl(f.project)}/..%2Foutside%2Fsecret.txt?type=read`,
    `${filesUrl(f.project)}/%2e%2e/outside?type=list`,
  ]) {
    const res = await f.call(url);
    assert.equal(res.status, 403, url);
    assert.deepEqual(await res.json(), { error: "Access denied" });
  }
  assert.equal((await f.call(filesUrl(join(f.project, "missing.txt"), "type=read"))).status, 404);
  assert.equal((await f.call(filesUrl(f.project, "type=nonsense"))).status, 400);
});

test("a link out of the project is listed with its target, refused below, and browsable once allowed", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.outside, "x.txt"), "x");
  symlinkSync(f.outside, join(f.project, "out"));
  symlinkSync(f.home, join(f.project, "up"));
  const { entries } = await json(f.call(filesUrl(f.project)));
  assert.deepEqual(entries.find((e: any) => e.name === "out"), { name: "out", isDir: true, size: 0, modified: "", outsideLinkTarget: f.outside });
  assert.equal(entries.find((e: any) => e.name === "up").outsideLinkEncloses, true, "a link above the project is confirmed first");
  assert.equal((await f.call(filesUrl(join(f.project, "out", "x.txt"), "type=read"))).status, 403);

  // A link sitting outside the folders cannot be allowed from there.
  symlinkSync(f.home, join(f.outside, "again"));
  assert.equal((await f.call(filesUrl(join(f.outside, "again"), "type=allow-link"), { target: f.home })).status, 403);
  assert.equal((await f.call(filesUrl(join(f.project, "out"), "type=allow-link"), { target: "/elsewhere" })).status, 409);
  assert.equal((await f.call(filesUrl(join(f.project, "a.txt"), "type=allow-link"), { target: f.outside })).status, 404);
  const allowed = await f.call(filesUrl(join(f.project, "out"), "type=allow-link"), { target: f.outside });
  assert.deepEqual(await allowed.json(), { path: f.outside });
  assert.equal((await json(f.call(filesUrl(join(f.project, "out", "x.txt"), "type=read")))).content, "x");
});

test("text reads in chunks with its language; a NUL makes it binary", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.project, "a.ts"), "const a = 1;\n");
  writeFileSync(join(f.project, "Dockerfile"), "FROM x\n");
  writeFileSync(join(f.project, "blob.bin"), Buffer.from([1, 0, 2]));
  const text = await json(f.call(filesUrl(join(f.project, "a.ts"), "type=read")));
  assert.equal(text.content, "const a = 1;\n");
  assert.equal(text.language, "typescript");
  assert.equal(text.truncated, false);
  assert.equal(text.size, 13);
  assert.equal(typeof text.mtime, "string");
  assert.equal((await json(f.call(filesUrl(join(f.project, "Dockerfile"), "type=read")))).language, "dockerfile");
  assert.equal((await json(f.call(filesUrl(join(f.project, "blob.bin"), "type=read")))).binary, true);
  assert.equal((await json(f.call(filesUrl(join(f.project, "a.ts"), "type=read&offset=6")))).content, "a = 1;\n");
  assert.equal((await f.call(filesUrl(join(f.project, "a.ts"), "type=read&offset=99"))).status, 400);
  assert.equal((await f.call(filesUrl(join(f.project, "a.ts"), "type=read&offset=-1"))).status, 400);
  assert.equal((await f.call(filesUrl(f.project, "type=read"))).status, 400, "a folder is not a file");
});

test("media streams with ranges; SVG and PDF carry their own policy", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.project, "clip.mp4"), Buffer.from("0123456789"));
  writeFileSync(join(f.project, "pic.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
  writeFileSync(join(f.project, "doc.pdf"), "%PDF-1.4\n");
  const whole = await f.call(filesUrl(join(f.project, "clip.mp4"), "type=read"));
  assert.equal(whole.headers.get("content-type"), "video/mp4");
  assert.equal(whole.headers.get("accept-ranges"), "bytes");
  assert.equal(await whole.text(), "0123456789");
  const part = await f.call(filesUrl(join(f.project, "clip.mp4"), "type=read"), undefined, "GET", { range: "bytes=2-4" });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 2-4/10");
  assert.equal(await part.text(), "234");
  const suffix = await f.call(filesUrl(join(f.project, "clip.mp4"), "type=read"), undefined, "GET", { range: "bytes=-3" });
  assert.equal(await suffix.text(), "789");
  const bad = await f.call(filesUrl(join(f.project, "clip.mp4"), "type=read"), undefined, "GET", { range: "bytes=20-" });
  assert.equal(bad.status, 416);
  assert.equal(bad.headers.get("content-range"), "bytes */10");

  const svg = await f.call(filesUrl(join(f.project, "pic.svg"), "type=read"));
  assert.match(svg.headers.get("content-security-policy") ?? "", /default-src 'none'.*sandbox; frame-ancestors 'self'/);
  const pdf = await f.call(filesUrl(join(f.project, "doc.pdf"), "type=read"));
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(pdf.headers.get("content-security-policy"), "frame-ancestors 'self'");
  assert.equal(pdf.headers.get("x-content-type-options"), "nosniff");

  const download = await f.call(filesUrl(join(f.project, "pic.svg"), "type=download"));
  assert.match(download.headers.get("content-disposition") ?? "", /^attachment; filename="pic.svg"/);
  const meta = await json(f.call(filesUrl(join(f.project, "doc.pdf"), "type=meta")));
  assert.deepEqual({ ...meta, mtime: undefined }, { size: 9, mtime: undefined, language: "pdf", mime: "application/pdf", previewKind: "pdf" });
});

test("an image over 10 MB is not previewed", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.project, "big.png"), Buffer.alloc(10 * 1024 * 1024 + 1));
  assert.equal((await f.call(filesUrl(join(f.project, "big.png"), "type=read"))).status, 413);
});

test("a DOCX previews as a sandboxed page; other files do not", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.project, "letter.docx"), docx("Dear reader"));
  writeFileSync(join(f.project, "broken.docx"), "not a zip");
  const res = await f.call(filesUrl(join(f.project, "letter.docx"), "type=preview"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(res.headers.get("content-security-policy") ?? "", /^default-src 'none'; img-src data:; .*sandbox; frame-ancestors 'self'$/);
  const html = await res.text();
  assert.match(html, /<p>Dear reader<\/p>/);
  assert.match(html, /letter\.docx/);
  assert.equal((await f.call(filesUrl(join(f.project, "broken.docx"), "type=preview"))).status, 400);
  writeFileSync(join(f.project, "a.txt"), "a");
  assert.equal((await f.call(filesUrl(join(f.project, "a.txt"), "type=preview"))).status, 400);
});

test("a file outside the folders reads when its session names it, never lists", async (t) => {
  const f = fixture(t);
  const file = join(f.outside, "report.txt");
  writeFileSync(file, "report");
  const said = f.session("22222222-2222-4222-8222-222222222222", f.project, [
    { type: "message", id: "a1", parentId: null, message: { role: "assistant", content: [{ type: "text", text: `Wrote ${file}:3` }] } },
  ]);
  const relayed = f.session("33333333-3333-4333-8333-333333333333", f.project, [
    { type: "message", id: "r1", parentId: null, message: { role: "toolResult", toolName: "mcp", content: [{ type: "text", text: file }] } },
  ]);
  assert.equal((await json(f.call(filesUrl(file, `type=read&sessionId=${said}`)))).content, "report");
  assert.equal((await f.call(filesUrl(f.outside, `type=list&sessionId=${said}`))).status, 403);
  assert.equal((await f.call(filesUrl(file, `type=read&sessionId=${relayed}`))).status, 403, "an MCP result does not count");
  assert.equal((await f.call(filesUrl(`${file}.bak`, `type=read&sessionId=${said}`))).status, 403, "only the exact path");
  assert.equal((await f.call(filesUrl(file, "type=read&sessionId=nope"))).status, 403);
});

test("a watch says connected, then each change", async (t) => {
  const f = fixture(t);
  const file = join(f.project, "live.txt");
  writeFileSync(file, "1");
  const res = await f.call(filesUrl(file, "type=watch"));
  assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  let text = "";
  const until = async (pattern: RegExp) => {
    while (!pattern.test(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
  };
  await until(/event: connected/);
  writeFileSync(file, "12345");
  await until(/event: change\ndata: \{"mtime":"[^"]+","size":5\}/);
  await reader.cancel();
  assert.equal((await f.call(filesUrl(f.project, "type=watch"))).status, 400);
});
