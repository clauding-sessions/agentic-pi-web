/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// The file routes on the fake pi (from Pi Web's list, language, range, stream,
// manage, upload, linked-directory and file-index route tests). The allow-list
// comes from the session list: each test's project is a session's folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import { filesModule } from "./index.ts";

type T = { after(fn: () => unknown): void; name: string };

const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "p2w-files-routes-")));
fs.writeFileSync(path.join(base, "gitconfig"), "");
// Keep the machine's git configuration out of the answers.
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_CONFIG_GLOBAL = path.join(base, "gitconfig");
process.env.GIT_CEILING_DIRECTORIES = base;
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const encode = (p: string) => p.split("/").filter(Boolean).map(encodeURIComponent).join("/");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8", stdio: "pipe" });

let count = 0;
/** A project folder that is a session's folder, and the app on the fake pi. */
function setup(t: T, files: Record<string, string> = {}) {
  const root = path.join(base, `case-${++count}`);
  const project = path.join(root, "project");
  fs.mkdirSync(project, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
    fs.writeFileSync(path.join(project, name), content);
  }
  const sessions = path.join(root, "agent", "sessions", "--project--");
  fs.mkdirSync(sessions, { recursive: true });
  const sessionId = `00000000-0000-4000-8000-${String(count).padStart(12, "0")}`;
  const sessionFile = path.join(sessions, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`);
  const records: object[] = [{ type: "session", version: 3, id: sessionId, timestamp: "2026-01-01T00:00:00.000Z", cwd: project }];
  const writeSession = (extra: object[] = []) => fs.writeFileSync(sessionFile, [...records, ...extra].map((r) => JSON.stringify(r)).join("\n") + "\n");
  writeSession();
  const { call, processes } = fakePiTestApp([filesModule], { PI_CODING_AGENT_DIR: path.join(root, "agent"), P2W_STATE_DIR: path.join(root, "state") });
  t.after(() => processes.closeAll());
  const get = (p: string, query = "", headers: Record<string, string> = {}) => call(`/api/files/${encode(p)}?${query}`, undefined, "GET", headers);
  const post = async (p: string, type: string, body: unknown = {}) => {
    const res = await call(`/api/files/${encode(p)}?type=${type}`, body);
    return { status: res.status, data: (await res.json()) as any };
  };
  const form = (dir: string, body: FormData, query: string) => call(`/api/files/${encode(dir)}?type=upload&${query}`, body);
  return { root, project, get, post, call, sessionId, writeSession, form };
}

const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;
const names = async (res: Response | Promise<Response>) => (await json(res)).entries.map((e: any) => e.name);

test("list: a Git work tree shows a tracked build/ and hides what it ignores; hidden=1 lists them with the reason, never .git", async (t) => {
  const { project, get } = setup(t, { ".gitignore": "dist/\n", "build/index.js": "", "dist/bundle.js": "bundle", "src/main.ts": "" });
  git(project, "init", "-q");
  git(project, "add", ".gitignore", "build", "src");
  assert.deepEqual(await names(get(project, "type=list")), ["build", "src", ".gitignore"]);
  const all = await json(get(project, "type=list&hidden=1"));
  assert.deepEqual(all.entries.map((e: any) => [e.name, e.hidden ?? null]), [["build", null], ["dist", "ignored"], ["src", null], [".gitignore", null]]);
  // Visibility only: an ignored file is still readable by its path.
  assert.equal((await json(get(path.join(project, "dist/bundle.js"), "type=read"))).content, "bundle");
});

test("list: outside Git the name list hides generated folders", async (t) => {
  const { project, get } = setup(t, { "node_modules/x.js": "", "src/a.ts": "", "a.pyc": "" });
  assert.deepEqual(await names(get(project, "type=list")), ["src"]);
});

test("refuses paths outside the folders, `..` in an encoded segment, and lists nothing a transcript names", async (t) => {
  const { root, project, get, call } = setup(t, { "a.txt": "a" });
  fs.writeFileSync(path.join(root, "secret.txt"), "secret");
  assert.equal((await get(path.join(root, "secret.txt"), "type=read")).status, 403);
  assert.equal((await get(root, "type=list")).status, 403);
  const climb = await call(`/api/files/${encode(project)}/x%2F..%2F..%2Fsecret.txt?type=read`);
  assert.equal(climb.status, 403);
  assert.equal((await get(path.join(project, "missing.txt"), "type=read")).status, 404);
  assert.equal((await get(project, "type=nope")).status, 400);
  const refused = await get(path.join(root, "secret.txt"), "type=read");
  assert.deepEqual(await refused.json(), { error: "Access denied" });
});

test("read: text with its language and version, Load more, a binary file without its bytes", async (t) => {
  const { project, get } = setup(t, { "a.tsx": "const x = <b/>;\n", "data.m": "x", "blob.bin": "PK\u0003\u0004\u0000\u0000" });
  const read = await json(get(path.join(project, "a.tsx"), "type=read"));
  assert.equal(read.content, "const x = <b/>;\n");
  assert.equal(read.language, "tsx");
  assert.equal(read.size, 16);
  assert.equal(typeof read.mtime, "string");
  assert.equal((await json(get(path.join(project, "data.m"), "type=read"))).language, "text");
  assert.equal((await json(get(path.join(project, "a.tsx"), "type=read&offset=6"))).content, "x = <b/>;\n");
  assert.equal((await get(path.join(project, "a.tsx"), "type=read&offset=99")).status, 400);
  assert.equal((await get(path.join(project, "a.tsx"), "type=read&offset=-1")).status, 400);
  const binary = await json(get(path.join(project, "blob.bin"), "type=read"));
  assert.equal(binary.binary, true);
  assert.equal(binary.content, "");
  assert.equal((await get(project, "type=read")).status, 400);
  const meta = await json(get(path.join(project, "a.tsx"), "type=meta"));
  assert.deepEqual({ ...meta, mtime: typeof meta.mtime }, { size: 16, mtime: "string", language: "tsx", mime: "text/plain", previewKind: null });
});

test("media: ranges as Pi Web served them, nosniff, SVG under a policy that runs nothing, downloads as attachments", async (t) => {
  const { project, get } = setup(t, { "clip.mp4": "0123456789", "pic.svg": "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>" });
  const clip = path.join(project, "clip.mp4");
  const whole = await get(clip, "type=read");
  assert.equal(whole.headers.get("content-type"), "video/mp4");
  assert.equal(whole.headers.get("accept-ranges"), "bytes");
  assert.equal(whole.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await whole.text(), "0123456789");
  const cases: [string, number, string | null, string][] = [
    ["bytes=2-4", 206, "bytes 2-4/10", "234"],
    ["bytes=7-", 206, "bytes 7-9/10", "789"],
    ["bytes=-3", 206, "bytes 7-9/10", "789"],
    ["bytes=8-99", 206, "bytes 8-9/10", "89"],
  ];
  for (const [range, status, contentRange, body] of cases) {
    const res = await get(clip, "type=read", { range });
    assert.equal(res.status, status, range);
    assert.equal(res.headers.get("content-range"), contentRange, range);
    assert.equal(await res.text(), body, range);
  }
  for (const range of ["bytes=-", "bytes=10-", "bytes=5-2", "items=0-1"]) {
    const res = await get(clip, "type=read", { range });
    assert.equal(res.status, 416, range);
    assert.equal(res.headers.get("content-range"), "bytes */10", range);
  }
  const svg = await get(path.join(project, "pic.svg"), "type=read");
  const csp = svg.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /\bsandbox\b/);
  assert.doesNotMatch(csp, /script-src/);
  const download = await get(path.join(project, "pic.svg"), "type=download");
  assert.match(download.headers.get("content-disposition") ?? "", /^attachment; filename="pic.svg"/);
  assert.equal((await get(path.join(project, "pic.svg"), "type=preview")).status, 400);
});

test("a file outside the folders is read (never listed) when the session's transcript names it", async (t) => {
  const { root, get, sessionId, writeSession } = setup(t);
  const outside = path.join(root, "notes", "plan.md");
  fs.mkdirSync(path.dirname(outside));
  fs.writeFileSync(outside, "# plan");
  fs.writeFileSync(path.join(root, "notes", "other.md"), "other");
  assert.equal((await get(outside, `type=read&sessionId=${sessionId}`)).status, 403);
  writeSession([{ type: "message", id: "a1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "assistant", content: [{ type: "text", text: `See ${outside}:3` }] } }]);
  assert.equal((await json(get(outside, `type=read&sessionId=${sessionId}`))).content, "# plan");
  assert.equal((await get(path.join(root, "notes", "other.md"), `type=read&sessionId=${sessionId}`)).status, 403);
  assert.equal((await get(path.dirname(outside), `type=list&sessionId=${sessionId}`)).status, 403);
  assert.equal((await get(outside, "type=read&sessionId=..")).status, 400);
});

test("a directory link out of the project is listed with its target, refused beneath until allowed, and only for the target shown", async (t) => {
  const { root, project, get, post } = setup(t, { "inner/inner.txt": "inner" });
  const elsewhere = path.join(root, "elsewhere");
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, "linked.txt"), "linked");
  fs.symlinkSync(elsewhere, path.join(project, "linked"), "dir");
  fs.symlinkSync(path.join(project, "inner"), path.join(project, "alias"), "dir");

  const listing = await json(get(project, "type=list"));
  const byName = Object.fromEntries(listing.entries.map((e: any) => [e.name, e]));
  assert.equal(byName.linked.outsideLinkTarget, elsewhere);
  assert.equal(byName.alias.outsideLinkTarget, undefined);
  assert.equal((await get(path.join(project, "linked", "linked.txt"), "type=read")).status, 403);
  assert.equal((await json(get(path.join(project, "alias", "inner.txt"), "type=read"))).content, "inner");

  assert.equal((await post(path.join(project, "linked"), "allow-link", { target: path.join(root, "other") })).status, 409);
  assert.equal((await post(path.join(project, "inner"), "allow-link", { target: path.join(project, "inner") })).status, 400);
  assert.equal((await post(path.join(project, "linked"), "allow-link", {})).status, 400);
  const allowed = await post(path.join(project, "linked"), "allow-link", { target: elsewhere });
  assert.deepEqual(allowed, { status: 200, data: { path: elsewhere } });
  assert.equal((await json(get(path.join(project, "linked", "linked.txt"), "type=read"))).content, "linked");
});

test("mkdir, rename, move and delete inside the project; a move never replaces", async (t) => {
  const { project, post } = setup(t, { "b.txt": "b", "src/a.txt": "a" });
  assert.equal((await post(project, "mkdir", { name: "docs" })).status, 200);
  assert.ok(fs.statSync(path.join(project, "docs")).isDirectory());
  assert.equal((await post(project, "mkdir", { name: "docs" })).status, 409);
  assert.deepEqual(await post(path.join(project, "b.txt"), "move", { destination: project, name: "c.txt" }), { status: 200, data: { path: path.join(project, "c.txt") } });
  fs.writeFileSync(path.join(project, "src", "c.txt"), "other");
  assert.equal((await post(path.join(project, "c.txt"), "move", { destination: path.join(project, "src"), name: "c.txt" })).status, 409);
  assert.equal(fs.readFileSync(path.join(project, "src", "c.txt"), "utf8"), "other");
  assert.equal((await post(path.join(project, "src"), "delete")).status, 200);
  assert.equal(fs.existsSync(path.join(project, "src")), false);
  fs.linkSync(path.join(project, "c.txt"), path.join(project, "hard.txt"));
  assert.equal((await post(path.join(project, "c.txt"), "move", { destination: project, name: "hard.txt" })).status, 409);
});

test("refuses .git, a folder into itself, paths in names, `..`, writes outside and the project folder; a link is deleted itself", async (t) => {
  const { root, project, post } = setup(t, { "b.txt": "b", "src/inner/x": "", ".git/HEAD": "ref" });
  for (const name of [".git", ".GIT", ".git."]) {
    assert.equal((await post(path.join(project, name), "delete")).status, 403, name);
    assert.equal((await post(project, "mkdir", { name })).status, 400, name);
  }
  assert.equal((await post(path.join(project, ".git", "HEAD"), "delete")).status, 403);
  assert.equal((await post(path.join(project, "b.txt"), "move", { destination: path.join(project, ".git"), name: "b.txt" })).status, 403);
  assert.equal((await post(path.join(project, "src"), "move", { destination: path.join(project, "src", "inner"), name: "src" })).status, 400);
  assert.equal((await post(path.join(project, "b.txt"), "move", { destination: project, name: "../b.txt" })).status, 400);
  assert.equal((await post(path.join(project, "b.txt"), "move", { destination: `${project}/src/..`, name: "x.txt" })).status, 403);
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "keep.txt"), "keep");
  assert.equal((await post(path.join(project, "b.txt"), "move", { destination: outside, name: "b.txt" })).status, 403);
  assert.equal((await post(outside, "mkdir", { name: "x" })).status, 403);
  assert.equal((await post(project, "delete")).status, 403);
  fs.symlinkSync(outside, path.join(project, "link"));
  assert.equal((await post(path.join(project, "link"), "delete")).status, 200);
  assert.equal(fs.readFileSync(path.join(outside, "keep.txt"), "utf8"), "keep");
  assert.equal(fs.readFileSync(path.join(project, ".git", "HEAD"), "utf8"), "ref");
});

test("upload: fresh files, conflicts by strategy, folders with their paths, unsafe paths and links refused", async (t) => {
  const { root, project, form, post } = setup(t, { "important.txt": "original" });
  const send = (files: [string, string][], query: string, paths?: string[]) => {
    const body = new FormData();
    for (const [name, content] of files) body.append("files", new File([content], name));
    for (const p of paths ?? []) body.append("paths", p);
    return form(project, body, query);
  };
  const conflict = await send([["important.txt", "new"], ["fresh.txt", "fresh"]], "conflict=error");
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: "One or more files already exist", conflicts: ["important.txt"], nonReplaceable: [] });
  assert.equal(fs.existsSync(path.join(project, "fresh.txt")), false);

  assert.deepEqual(await json(send([["important.txt", "new"], ["fresh.txt", "fresh"]], "conflict=skip")), { uploaded: ["fresh.txt"], skipped: ["important.txt"], errors: [] });
  assert.equal(fs.readFileSync(path.join(project, "important.txt"), "utf8"), "original");
  assert.deepEqual(await json(send([["important.txt", "new"]], "conflict=overwrite")), { uploaded: ["important.txt"], skipped: [], errors: [] });
  assert.equal(fs.readFileSync(path.join(project, "important.txt"), "utf8"), "new");
  assert.deepEqual(fs.readdirSync(project).sort(), ["fresh.txt", "important.txt"], "no staging folder left behind");

  assert.deepEqual(await json(send([["a.csv", "a"], ["b.csv", "b"]], "conflict=error", ["data/a.csv", "data/sub/b.csv"])), { uploaded: ["data/a.csv", "data/sub/b.csv"], skipped: [], errors: [] });
  assert.equal(fs.readFileSync(path.join(project, "data", "sub", "b.csv"), "utf8"), "b");
  for (const unsafe of ["../x.csv", "/etc/x", "repo/.git/config", "a\\b.csv"]) {
    assert.equal((await send([["x", "x"]], "conflict=error", [unsafe])).status, 400, unsafe);
  }
  assert.equal((await send([["x", "x"]], "conflict=error", ["one", "two"])).status, 400);

  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(project, "linked"), "dir");
  const through = await json(send([["x.csv", "x"]], "conflict=error", ["linked/x.csv"]));
  assert.deepEqual(through, { uploaded: [], skipped: [], errors: [{ name: "linked/x.csv", error: "linked is not a folder" }] });
  assert.deepEqual(fs.readdirSync(outside), []);
  const dirConflict = await json(send([["data", "x"]], "conflict=overwrite"));
  assert.deepEqual(dirConflict.errors, [{ name: "data", error: "Cannot replace a directory or symbolic link" }]);

  const check = await post(project, "upload-check", { paths: ["important.txt", "data/a.csv", "new.txt", "linked/x"] });
  assert.deepEqual(check, { status: 200, data: { conflicts: ["important.txt", "data/a.csv"], nonReplaceable: [] } });
  assert.equal((await send([["x", "x"]], "conflict=rename")).status, 400);
  assert.equal((await form(outside, new FormData(), "conflict=error")).status, 403);
});

test("upload: one request may carry 100MB of files, not one byte more", async (t) => {
  const { project, form } = setup(t);
  const body = new FormData();
  body.append("files", new File([new Uint8Array(60 * 1024 * 1024)], "a.bin"));
  body.append("files", new File([new Uint8Array(40 * 1024 * 1024 + 1)], "b.bin"));
  const res = await form(project, body, "conflict=error");
  assert.equal(res.status, 413);
  assert.deepEqual(fs.readdirSync(project), []);
});

test("watch: connected, then a change with the file's version", async (t) => {
  const { project, get } = setup(t, { "w.txt": "1" });
  const res = await get(path.join(project, "w.txt"), "type=watch&holder=page-1");
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  const until = async (pattern: RegExp) => {
    while (!pattern.test(text)) text += (await reader.read()).value ?? "";
  };
  await until(/event: connected/);
  fs.writeFileSync(path.join(project, "w.txt"), "22");
  await until(/event: change\ndata: \{"mtime":"[^"]+","size":2\}/);
  await reader.cancel();
  // A file that does not exist yet can be watched in a folder that does.
  const pending = await get(path.join(project, "later.txt"), "type=watch");
  assert.equal(pending.status, 200);
  await pending.body!.cancel();
  assert.equal((await get(path.join(project, "nope", "later.txt"), "type=watch")).status, 403);
});

test("the @ index: the project's files, ranked matches, a file in a merge conflict once, folders outside refused", async (t) => {
  const { root, project, call } = setup(t, { "keep.txt": "base\n", "other.txt": "x\n" });
  git(project, "init", "-q", "-b", "main");
  git(project, "add", ".");
  git(project, "commit", "-qm", "base");
  git(project, "checkout", "-qb", "other");
  fs.writeFileSync(path.join(project, "keep.txt"), "other\n");
  git(project, "commit", "-qam", "other");
  git(project, "checkout", "-q", "main");
  fs.writeFileSync(path.join(project, "keep.txt"), "main\n");
  git(project, "commit", "-qam", "main");
  assert.throws(() => git(project, "merge", "other"));
  fs.writeFileSync(path.join(project, "new file.txt"), "n\n");

  const listed = await json(call(`/api/file-index?cwd=${encodeURIComponent(project)}`));
  assert.deepEqual(listed.files.sort(), ["keep.txt", "new file.txt", "other.txt"]);
  assert.equal(listed.truncated, false);
  const matches = await json(call(`/api/file-index?cwd=${encodeURIComponent(project)}&q=kee`));
  assert.deepEqual(matches.matches[0], { path: "keep.txt", isDir: false });
  assert.equal((await call(`/api/file-index?cwd=${encodeURIComponent(root)}`)).status, 403);
  assert.equal((await call("/api/file-index?cwd=relative")).status, 400);
});
