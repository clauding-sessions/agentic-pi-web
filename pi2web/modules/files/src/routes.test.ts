// The allowed folders from pi's sessions, a file a session mentions, the DOCX
// preview and the @-mention index (from Pi Web's file-index route test).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { fileUrl, filesApp } from "./test-support.ts";

const ID = "11111111-1111-4111-8111-111111111111";

/** A session of pi's in `cwd` whose assistant mentions `text`. */
function writeSession(agentDir: string, cwd: string, text: string, toolResult?: { toolName: string; text: string }): void {
  const dir = join(agentDir, "sessions", "--p--");
  mkdirSync(dir, { recursive: true });
  const records: unknown[] = [
    { type: "session", version: 3, id: ID, timestamp: "2026-01-01T00:00:00.000Z", cwd },
    { type: "message", id: "aaaaaaaa", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "assistant", content: [{ type: "text", text }] } },
  ];
  if (toolResult) {
    records.push({ type: "message", id: "bbbbbbbb", parentId: "aaaaaaaa", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "toolResult", toolCallId: "c", toolName: toolResult.toolName, content: [{ type: "text", text: toolResult.text }] } });
  }
  writeFileSync(join(dir, `2026-01-01T00-00-00-000Z_${ID}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

test("a session's folder is allowed without a choice; others are not", async (t) => {
  const app = filesApp(t);
  const project = mkdtempSync(join(app.base, "project-"));
  const other = mkdtempSync(join(app.base, "other-"));
  writeFileSync(join(project, "a.txt"), "a");
  writeFileSync(join(other, "b.txt"), "b");
  writeSession(join(app.base, "agent"), project, "hello");
  assert.equal((await app.json(fileUrl(join(project, "a.txt"), "read"))).data.content, "a");
  assert.equal((await app.json(fileUrl(join(other, "b.txt"), "read"))).status, 403);
});

test("a file outside the folders opens read-only when the session names it, by trusted text only", async (t) => {
  const app = filesApp(t);
  const project = mkdtempSync(join(app.base, "project-"));
  const outside = mkdtempSync(join(app.base, "outside-"));
  const shot = join(outside, "shot.png");
  const remote = join(outside, "remote.txt");
  writeFileSync(shot, "png");
  writeFileSync(remote, "remote");
  writeSession(join(app.base, "agent"), project, `Screenshot: ${shot} (saved)`, { toolName: "mcp_fetch", text: `see ${remote}` });
  const read = await app.fetch(fileUrl(shot, "read", `&sessionId=${ID}`));
  assert.equal(read.status, 200);
  assert.equal(await read.text(), "png");
  assert.equal((await app.json(fileUrl(shot, "read"))).status, 403, "only with the session");
  assert.equal((await app.json(fileUrl(shot, "meta", `&sessionId=${ID}`))).status, 200);
  // Never a listing, never a write.
  assert.equal((await app.json(fileUrl(outside, "list", `&sessionId=${ID}`))).status, 403);
  assert.equal((await app.post(fileUrl(shot, "delete", `&sessionId=${ID}`), {})).status, 403);
  // An MCP result is text a remote party wrote: it authorizes nothing.
  assert.equal((await app.json(fileUrl(remote, "read", `&sessionId=${ID}`))).status, 403);
  assert.equal((await app.json(fileUrl(shot, "read", "&sessionId=../../x"))).status, 400);
});

/** A .docx as a stored (uncompressed) zip: the three parts mammoth needs. */
function docx(body: string): Buffer {
  const parts: Record<string, string> = {
    "[Content_Types].xml": '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels": '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${body}</w:t></w:r></w:p></w:body></w:document>`,
  };
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(parts)) {
    const data = Buffer.from(text);
    const nameBytes = Buffer.from(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

test("a DOCX preview is HTML that runs no script and loads nothing", async (t) => {
  const app = filesApp(t);
  const project = mkdtempSync(join(app.base, "project-"));
  app.roots.allow(project);
  writeFileSync(join(project, "letter.docx"), docx("Dear &lt;script&gt;reader"));
  const res = await app.fetch(fileUrl(join(project, "letter.docx"), "preview"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'self'/);
  assert.doesNotMatch(csp, /script-src/);
  const html = await res.text();
  assert.match(html, /<p>Dear &lt;script&gt;reader<\/p>/);
  assert.match(html, /class="file-title">letter\.docx</);

  writeFileSync(join(project, "broken.docx"), "not a zip");
  assert.deepEqual(await (await app.fetch(fileUrl(join(project, "broken.docx"), "preview"))).json(), { error: "Could not preview this document" });
  writeFileSync(join(project, "a.txt"), "x");
  assert.equal((await app.fetch(fileUrl(join(project, "a.txt"), "preview"))).status, 400);
  writeFileSync(join(project, "huge.docx"), Buffer.alloc(10 * 1024 * 1024 + 1));
  assert.equal((await app.fetch(fileUrl(join(project, "huge.docx"), "preview"))).status, 413);
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "pipe" });

test("the @ index lists a file in a merge conflict once", async (t) => {
  const app = filesApp(t);
  const root = mkdtempSync(join(app.base, "repo-"));
  app.roots.allow(root);
  git(root, "init", "--quiet", "-b", "main");
  writeFileSync(join(root, "keep.txt"), "base\n");
  writeFileSync(join(root, "other.txt"), "x\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  git(root, "checkout", "-qb", "other");
  writeFileSync(join(root, "keep.txt"), "other\n");
  git(root, "commit", "-qam", "other");
  git(root, "checkout", "-q", "main");
  writeFileSync(join(root, "keep.txt"), "main\n");
  git(root, "commit", "-qam", "main");
  assert.throws(() => git(root, "merge", "other"));
  writeFileSync(join(root, "new file.txt"), "n\n");
  const { data } = await app.json(`/api/file-index?cwd=${encodeURIComponent(root)}`);
  assert.deepEqual((data.files as string[]).sort(), ["keep.txt", "new file.txt", "other.txt"]);
  assert.equal(data.truncated, false);
});

test("the @ index walks a folder outside Git, searches on the server, and checks its folder", async (t) => {
  const app = filesApp(t);
  const root = mkdtempSync(join(app.base, "plain-"));
  app.roots.allow(root);
  mkdirSync(join(root, "src", "deep"), { recursive: true });
  mkdirSync(join(root, "node_modules", "x"), { recursive: true });
  writeFileSync(join(root, "src", "deep", "needle.ts"), "");
  writeFileSync(join(root, "node_modules", "x", "needle.js"), "");
  writeFileSync(join(root, "top.md"), "");
  const all = await app.json(`/api/file-index?cwd=${encodeURIComponent(root)}`);
  assert.deepEqual((all.data.files as string[]).sort(), ["src/deep/needle.ts", "top.md"]);
  const found = await app.json(`/api/file-index?cwd=${encodeURIComponent(root)}&q=needle`);
  assert.deepEqual((found.data.matches as { path: string }[]).map((m) => m.path), ["src/deep/needle.ts"]);
  assert.equal((await app.json(`/api/file-index?cwd=${encodeURIComponent(app.base)}`)).status, 403);
  assert.equal((await app.json("/api/file-index?cwd=relative")).status, 400);
  assert.equal((await app.json(`/api/file-index?cwd=${encodeURIComponent(join(root, "top.md"))}`)).status, 400);
});
