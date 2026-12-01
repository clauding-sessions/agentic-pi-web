// Listing, reading, ranges, headers, back-pressure and languages (from Pi
// Web's list-, range-, stream-, backpressure- and language-route tests).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileUrl, filesApp } from "./test-support.ts";

type T = Parameters<typeof filesApp>[0];

function fixture(t: T) {
  const app = filesApp(t);
  const root = mkdtempSync(join(app.base, "project-"));
  app.roots.allow(root);
  return { ...app, root };
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "pipe" });

async function names(app: ReturnType<typeof fixture>, dir: string, hidden = false): Promise<unknown[]> {
  const { status, data } = await app.json(fileUrl(dir, "list", hidden ? "&hidden=1" : ""));
  assert.equal(status, 200);
  return (data.entries as { name: string; hidden?: string }[]).map((e) => (hidden ? [e.name, e.hidden ?? null] : e.name));
}

test("lists a tracked build/ in a Git work tree and hides what it ignores", async (t) => {
  const app = fixture(t);
  const repo = join(app.root, "repo");
  mkdirSync(join(repo, "build"), { recursive: true });
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
  writeFileSync(join(repo, "build", "bundle.js"), "bundle");
  writeFileSync(join(repo, "ignored.txt"), "x");
  writeFileSync(join(repo, "src", "a.ts"), "a");
  git(repo, "init", "-q");
  git(repo, "add", "build", "src", ".gitignore");
  assert.deepEqual(await names(app, repo), ["build", "src", ".gitignore"]);
  const read = await app.json(fileUrl(join(repo, "build", "bundle.js"), "read"));
  assert.equal(read.status, 200);
  assert.equal(read.data.content, "bundle");
  // Hidden entries stay readable: visibility is no access rule.
  assert.equal((await app.json(fileUrl(join(repo, "ignored.txt"), "read"))).data.content, "x");
});

test("keeps the name list for a folder outside Git", async (t) => {
  const app = fixture(t);
  mkdirSync(join(app.root, "node_modules"));
  mkdirSync(join(app.root, "src"));
  writeFileSync(join(app.root, "x.pyc"), "");
  assert.deepEqual(await names(app, app.root), ["src"]);
});

test("hidden=1 also lists ignored and name-list entries with their reason, never .git", async (t) => {
  const app = fixture(t);
  const repo = join(app.root, "repo");
  mkdirSync(join(repo, "node_modules"), { recursive: true });
  writeFileSync(join(repo, ".gitignore"), "secret.env\n");
  writeFileSync(join(repo, "secret.env"), "");
  writeFileSync(join(repo, ".DS_Store"), "");
  git(repo, "init", "-q");
  // Inside Git, Git decides: an unignored node_modules is shown.
  assert.deepEqual(await names(app, repo, true), [
    ["node_modules", null],
    [".gitignore", null],
    ["secret.env", "ignored"],
  ]);
  const plain = join(app.root, "plain");
  mkdirSync(join(plain, "node_modules"), { recursive: true });
  assert.deepEqual(await names(app, plain, true), [["node_modules", "excluded"]]);
});

test("a repository's fsmonitor hook never runs when a folder is listed (S5)", async (t) => {
  const app = fixture(t);
  const repo = join(app.root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q");
  const marker = join(app.base, "fsmonitor-ran");
  const hook = join(app.base, "hook.sh");
  writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  git(repo, "config", "core.fsmonitor", hook);
  writeFileSync(join(repo, "tracked.txt"), "x");
  writeFileSync(join(repo, ".gitignore"), "ignored\n");
  git(repo, "-c", "core.fsmonitor=false", "add", ".");
  mkdirSync(join(repo, "ignored"));
  assert.deepEqual(await names(app, repo), [".gitignore", "tracked.txt"]);
  assert.equal((await app.json(`/api/file-index?cwd=${encodeURIComponent(repo)}`)).status, 200);
  const { existsSync } = await import("node:fs");
  assert.equal(existsSync(marker), false, "the hook ran");
});

test("lists a link that leaves the project with its target, and only an allow opens it", async (t) => {
  const app = fixture(t);
  const hub = join(app.root, "hub");
  const elsewhere = join(app.base, "elsewhere");
  const second = join(app.base, "second");
  for (const dir of [join(hub, "inner"), elsewhere, second]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(hub, "inner", "inner.txt"), "inner");
  writeFileSync(join(elsewhere, "linked.txt"), "linked");
  symlinkSync(elsewhere, join(hub, "linked"));
  symlinkSync(second, join(hub, "second"));
  symlinkSync(join(hub, "inner"), join(hub, "alias"));

  const { data } = await app.json(fileUrl(hub, "list"));
  const byName = Object.fromEntries((data.entries as { name: string }[]).map((e) => [e.name, e]));
  assert.deepEqual(byName.linked, { name: "linked", isDir: true, size: 0, modified: "", outsideLinkTarget: elsewhere });
  assert.deepEqual(byName.alias, { name: "alias", isDir: true, size: 0, modified: "" });
  assert.equal((await app.json(fileUrl(join(hub, "linked"), "list"))).status, 403);
  assert.equal((await app.json(fileUrl(join(hub, "linked", "linked.txt"), "read"))).status, 403);
  // A link that stays inside needs no allow.
  assert.equal((await app.json(fileUrl(join(hub, "alias", "inner.txt"), "read"))).data.content, "inner");

  // allow-link: only a link inside the roots, only the target the listing showed, only JSON.
  assert.equal((await app.post(fileUrl(join(hub, "inner"), "allow-link"), { target: join(hub, "inner") })).status, 400);
  assert.equal((await app.post(fileUrl(join(elsewhere, "linked.txt"), "allow-link"), { target: elsewhere })).status, 403);
  assert.equal((await app.post(fileUrl(join(hub, "linked"), "allow-link"), {})).status, 400);
  assert.equal((await app.post(fileUrl(join(hub, "linked"), "allow-link"), { target: elsewhere }, "text/plain")).status, 415);
  assert.equal((await app.post(fileUrl(join(hub, "linked"), "allow-link"), { target: second })).status, 409);
  assert.equal((await app.json(fileUrl(join(hub, "linked"), "list"))).status, 403);

  const allowed = await app.post(fileUrl(join(hub, "linked"), "allow-link"), { target: elsewhere });
  assert.deepEqual([allowed.status, allowed.data], [200, { path: elsewhere }]);
  assert.equal((await app.json(fileUrl(join(hub, "linked", "linked.txt"), "read"))).data.content, "linked");
  const after = Object.fromEntries(((await app.json(fileUrl(hub, "list"))).data.entries as { name: string; outsideLinkTarget?: string }[]).map((e) => [e.name, e]));
  assert.equal(after.linked?.outsideLinkTarget, undefined);
  // Every other link is still its own decision.
  assert.equal(after.second?.outsideLinkTarget, second);
});

test("a link to the home folder or a parent of the project is marked as enclosing it", async (t) => {
  const app = fixture(t);
  symlinkSync(app.base, join(app.root, "up"));
  const { data } = await app.json(fileUrl(app.root, "list"));
  assert.deepEqual((data.entries as unknown[])[0], { name: "up", isDir: true, size: 0, modified: "", outsideLinkTarget: app.base, outsideLinkEncloses: true });
});

test("a `..` inside an encoded segment cannot climb out through a link", async (t) => {
  const app = fixture(t);
  const outside = join(app.base, "outside");
  mkdirSync(outside);
  symlinkSync(join(outside), join(app.root, "linked"));
  writeFileSync(join(app.base, "beside.txt"), "outside");
  writeFileSync(join(app.root, "beside.txt"), "inside");
  // `%2F` survives URL parsing: the route sees one segment `linked/../beside.txt`.
  const encoded = `/api/files/${app.root.split("/").filter(Boolean).map(encodeURIComponent).join("/")}/${encodeURIComponent("linked/../beside.txt")}?type=read`;
  const res = await app.json(encoded);
  assert.deepEqual([res.status, res.data], [403, { error: "Access denied" }]);
  // Query paths are not normalized by URL parsing; the file index refuses them too.
  assert.equal((await app.json(`/api/file-index?cwd=${encodeURIComponent(`${app.root}/linked/..`)}`)).status, 403);
  assert.equal((await app.json("/api/files/tmp/%E0%A4%A?type=read")).status, 400);
});

test("paths outside the allowed folders are refused, missing ones are not found", async (t) => {
  const app = fixture(t);
  writeFileSync(join(app.base, "secret.txt"), "secret");
  assert.equal((await app.json(fileUrl(join(app.base, "secret.txt"), "read"))).status, 403);
  assert.equal((await app.json(fileUrl(join(app.base), "list"))).status, 403);
  assert.equal((await app.json(fileUrl(join(app.root, "nope.txt"), "read"))).status, 404);
  assert.equal((await app.json(fileUrl(app.root, "read"))).status, 400);
  assert.equal((await app.json(fileUrl(app.root, "bogus"))).status, 400);
  // A link to a file outside is refused by its real path.
  symlinkSync(join(app.base, "secret.txt"), join(app.root, "secret-link"));
  assert.equal((await app.json(fileUrl(join(app.root, "secret-link"), "read"))).status, 403);
});

test("download ranges need one bound and keep valid suffix and open ranges", async (t) => {
  const app = fixture(t);
  const file = join(app.root, "data.bin");
  writeFileSync(file, "abcdef");
  const invalid = await app.fetch(fileUrl(file, "download"), { headers: { range: "bytes=-" } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("content-range"), "bytes */6");
  for (const [range, content, contentRange] of [["bytes=-2", "ef", "bytes 4-5/6"], ["bytes=2-", "cdef", "bytes 2-5/6"], ["bytes=1-2", "bc", "bytes 1-2/6"], ["bytes=4-99", "ef", "bytes 4-5/6"]]) {
    const res = await app.fetch(fileUrl(file, "download"), { headers: { range: range ?? "" } });
    assert.equal(res.status, 206, range);
    assert.equal(await res.text(), content);
    assert.equal(res.headers.get("content-range"), contentRange);
  }
  assert.equal((await app.fetch(fileUrl(file, "download"), { headers: { range: "bytes=9-" } })).status, 416);
  const whole = await app.fetch(fileUrl(file, "download"));
  assert.equal(whole.headers.get("content-disposition"), `attachment; filename="data.bin"; filename*=UTF-8''data.bin`);
  assert.equal(whole.headers.get("content-length"), "6");
  assert.equal(whole.headers.get("accept-ranges"), "bytes");
});

test("file bytes are never sniffable, and SVG runs no script when opened directly", async (t) => {
  const app = fixture(t);
  writeFileSync(join(app.root, "a.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  writeFileSync(join(app.root, "a.png"), "png");
  writeFileSync(join(app.root, "a.pdf"), "%PDF-1.4");
  const svg = await app.fetch(fileUrl(join(app.root, "a.svg"), "read"));
  assert.equal(svg.headers.get("content-type"), "image/svg+xml");
  assert.equal(svg.headers.get("x-content-type-options"), "nosniff");
  const csp = svg.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /(^|; )sandbox$/);
  assert.doesNotMatch(csp, /script-src/);
  const png = await app.fetch(fileUrl(join(app.root, "a.png"), "read"));
  assert.match(png.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.equal(png.headers.get("content-disposition"), `inline; filename="a.png"; filename*=UTF-8''a.png`);
  // The viewer frames a PDF; nothing else may.
  const pdf = await app.fetch(fileUrl(join(app.root, "a.pdf"), "read"));
  assert.equal(pdf.headers.get("content-security-policy"), "frame-ancestors 'self'");
});

test("an image over 10 MB is not previewed", async (t) => {
  const app = fixture(t);
  writeFileSync(join(app.root, "big.png"), Buffer.alloc(10 * 1024 * 1024 + 1));
  assert.equal((await app.json(fileUrl(join(app.root, "big.png"), "read"))).status, 413);
  assert.equal((await app.fetch(fileUrl(join(app.root, "big.png"), "download"))).status, 200);
});

test("a download is read from disk only as fast as the client takes it", async (t) => {
  const app = fixture(t);
  const size = 64 * 1024 * 1024;
  const bytes = Buffer.alloc(size, 7);
  writeFileSync(join(app.root, "big.bin"), bytes);
  const baseline = process.memoryUsage().arrayBuffers;
  const res = await app.fetch(fileUrl(join(app.root, "big.bin"), "download"));
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  let read = (await reader.read()).value?.length ?? 0;
  await new Promise((r) => setTimeout(r, 300));
  // Nothing piles up for a client that reads nothing.
  const held = process.memoryUsage().arrayBuffers - baseline;
  assert.ok(held < size / 4, `held ${held} of ${size} bytes for a client that read one chunk`);
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    read += chunk.value.length;
  }
  assert.equal(read, size);
});

test("text reads come in pages that end on a character, and binary files say so", async (t) => {
  const app = fixture(t);
  const text = "ä".repeat(200_000);
  writeFileSync(join(app.root, "long.txt"), text);
  const first = await app.json(fileUrl(join(app.root, "long.txt"), "read"));
  assert.equal(first.data.truncated, true);
  assert.equal(first.data.binary, false);
  assert.equal(first.data.size, Buffer.byteLength(text));
  const second = await app.json(fileUrl(join(app.root, "long.txt"), "read", `&offset=${String(first.data.nextOffset)}`));
  assert.equal(String(first.data.content) + String(second.data.content), text);
  assert.equal(second.data.truncated, false);
  assert.equal((await app.json(fileUrl(join(app.root, "long.txt"), "read", "&offset=-1"))).status, 400);
  assert.equal((await app.json(fileUrl(join(app.root, "long.txt"), "read", "&offset=99999999"))).status, 400);
  writeFileSync(join(app.root, "archive.zip"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]));
  const zip = await app.json(fileUrl(join(app.root, "archive.zip"), "read"));
  assert.deepEqual([zip.data.binary, zip.data.content, zip.data.size], [true, "", 8]);
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("héllo", "utf16le")]);
  writeFileSync(join(app.root, "u16.txt"), utf16);
  assert.equal((await app.json(fileUrl(join(app.root, "u16.txt"), "read"))).data.content, "héllo");
});

test("meta names size, time, language, type and preview kind", async (t) => {
  const app = fixture(t);
  writeFileSync(join(app.root, "doc.docx"), "x");
  writeFileSync(join(app.root, "a.ts"), "let a;");
  const docx = await app.json(fileUrl(join(app.root, "doc.docx"), "meta"));
  assert.equal(docx.data.previewKind, "docx");
  assert.equal(docx.data.mime, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  const ts = await app.json(fileUrl(join(app.root, "a.ts"), "meta"));
  assert.deepEqual([ts.data.size, ts.data.language, ts.data.mime, ts.data.previewKind], [6, "typescript", "text/plain", null]);
  assert.match(String(ts.data.mtime), /^\d{4}-\d\d-\d\dT/);
});

test("every language a source file gets is a Prism grammar, or text", async (t) => {
  const app = fixture(t);
  const { refractor } = await import("refractor/all");
  const exts = ["ts", "tsx", "js", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "cpp", "cs", "mm", "ex", "hs", "nix", "html", "vue", "css", "scss", "json", "yaml", "toml", "ini", "xml", "md", "tex", "sh", "ps1", "bat", "sql", "graphql", "proto", "tf", "diff", "r", "zig", "dart", "lua", "clj", "properties", "groovy"];
  const languages: Record<string, unknown> = {};
  for (const name of [...exts.map((e) => `sample.${e}`), "Dockerfile", "Makefile", ".env.local", "plot.m"]) {
    writeFileSync(join(app.root, name), "x\n");
    const language = (await app.json(fileUrl(join(app.root, name), "read"))).data.language;
    languages[name] = language;
    if (language !== "text") assert.equal(refractor.registered(String(language)), true, `${name}: ${String(language)}`);
  }
  // Only HTML and Markdown open the viewer's Preview; an ambiguous `.m` stays plain.
  assert.deepEqual(Object.entries(languages).filter(([, l]) => l === "html" || l === "markdown").map(([n]) => n), ["sample.html", "sample.md"]);
  assert.equal(languages["sample.vue"], "markup");
  assert.equal(languages["plot.m"], "text");
});
