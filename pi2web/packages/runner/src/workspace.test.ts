// What the orchestrator reads of this PC (T12.4): only the allowed folders'
// sessions, files and Git, links resolved; session files and files in chunks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LIMITS } from "@pi2web/remote-protocol";
import { RequestError } from "./control-error.ts";
import { protectedFolders as protectedFoldersFor } from "./protected.ts";
import { Workspace } from "./workspace.ts";

function setup(t: { after(fn: () => unknown): void }) {
  const root = mkdtempSync(join(tmpdir(), "p2w-workspace-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, "project");
  const secret = join(root, "secret");
  const sessions = join(root, "sessions");
  mkdirSync(project);
  mkdirSync(secret);
  writeFileSync(join(secret, "key.txt"), "secret");
  symlinkSync(secret, join(project, "out"));
  const session = (id: string, cwd: string, text: string) => {
    mkdirSync(join(sessions, id), { recursive: true });
    const lines = [
      { type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd },
      { type: "message", id: "a1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: text } },
    ];
    writeFileSync(join(sessions, id, `2026-01-01T00-00-00-000Z_${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  };
  session("in-project", project, "x".repeat(LIMITS.readChunkBytes + 10));
  session("in-secret", secret, "hidden");
  const workspace = new Workspace({ folders: () => [project], sessionsDir: async () => sessions });
  return { root, project, secret, workspace };
}

const refused = (code: string) => (error: unknown) => error instanceof RequestError && error.code === code;

test("sessions: only those whose folder is allowed are listed and read, the file in chunks", async (t) => {
  const { project, workspace } = setup(t);
  const listed = await workspace.answer("sessions.list", {});
  assert.deepEqual(listed.sessions.map((s) => [s.sessionId, s.cwd]), [["in-project", project]]);
  assert.ok(listed.sessions[0]!.firstMessage.length <= 200);

  const first = await workspace.answer("session.read", { sessionId: "in-project", offset: 0 });
  assert.equal(first.eof, false);
  const bytes = Buffer.from(first.data, "base64").length;
  assert.equal(bytes, LIMITS.readChunkBytes);
  const rest = await workspace.answer("session.read", { sessionId: "in-project", offset: bytes });
  assert.equal(rest.eof, true);
  assert.equal(bytes + Buffer.from(rest.data, "base64").length, first.size);
  await assert.rejects(workspace.answer("session.read", { sessionId: "in-secret", offset: 0 }), refused("not_found"));
});

test("files: the allowed folder is read; a link out of it and paths outside are refused", async (t) => {
  const { project, secret, workspace } = setup(t);
  writeFileSync(join(project, "a.txt"), "hello");
  const listed = await workspace.answer("files.list", { path: project, hidden: false });
  assert.deepEqual(listed.entries.map((e) => e.name), ["a.txt"]);
  assert.equal((await workspace.answer("files.text", { path: join(project, "a.txt"), offset: 0 })).content, "hello");
  const bytes = await workspace.answer("files.bytes", { path: join(project, "a.txt"), offset: 0 });
  assert.equal(Buffer.from(bytes.data, "base64").toString(), "hello");
  assert.equal(bytes.eof, true);
  for (const path of [join(project, "out", "key.txt"), join(secret, "key.txt")]) {
    await assert.rejects(workspace.answer("files.text", { path, offset: 0 }), refused("not_allowed"), path);
  }
  await assert.rejects(workspace.answer("files.list", { path: secret, hidden: false }), refused("not_allowed"));
});

test("git: status and diff of the allowed folder only", async (t) => {
  const { root, project, workspace } = setup(t);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "ignore" });
  writeFileSync(join(project, "a.txt"), "one\n");
  writeFileSync(join(root, "above.txt"), "one\n");
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  writeFileSync(join(project, "a.txt"), "two\n");
  writeFileSync(join(root, "above.txt"), "two\n");
  const status = await workspace.answer("git.status", { cwd: project });
  // The repository reaches above the allowed folder: its root and the file there stay out.
  assert.equal(status.repositoryRoot, null);
  assert.deepEqual(status.files.map((f) => f.filePath), [join(project, "a.txt")]);
  const diff = await workspace.answer("git.diff", { cwd: project, path: join(project, "a.txt") });
  assert.match(diff.patch ?? "", /\+two/);
  await assert.rejects(workspace.answer("git.diff", { cwd: project, path: join(root, "above.txt") }), refused("not_allowed"));
  await assert.rejects(workspace.answer("git.status", { cwd: root }), refused("not_allowed"));
});

test("protected folders stay out even when an allowed folder holds them (`--folder ~`)", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "p2w-workspace-home-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const agent = join(home, ".pi", "agent");
  const runner = join(home, ".config", "pi2web-runner");
  mkdirSync(agent, { recursive: true });
  mkdirSync(runner, { recursive: true });
  mkdirSync(join(home, "project"));
  writeFileSync(join(agent, "auth.json"), '{"key":"secret"}');
  writeFileSync(join(runner, "device.key"), "secret");
  writeFileSync(join(home, "project", "a.txt"), "hello");
  symlinkSync(agent, join(home, "project", "agent-link"));
  execFileSync("git", ["init", "-q"], { cwd: home });
  const protectedFolders = protectedFoldersFor({ dir: runner, env: { HOME: home } });
  const workspace = new Workspace({ folders: () => [home], sessionsDir: async () => join(agent, "sessions"), protectedFolders: () => protectedFolders });

  const pi = await workspace.answer("files.list", { path: join(home, ".pi"), hidden: true });
  assert.deepEqual(pi.entries.map((e) => e.name), [], "pi's agent folder is not listed");
  const project = await workspace.answer("files.list", { path: join(home, "project"), hidden: true });
  assert.deepEqual(project.entries.map((e) => e.name), ["a.txt"], "nor a link to it");
  await assert.rejects(workspace.answer("files.list", { path: agent, hidden: true }), refused("not_allowed"));
  await assert.rejects(workspace.answer("files.text", { path: join(agent, "auth.json"), offset: 0 }), refused("not_allowed"));
  await assert.rejects(workspace.answer("files.bytes", { path: join(runner, "device.key"), offset: 0 }), refused("not_allowed"));
  await assert.rejects(workspace.answer("files.text", { path: join(home, "project", "agent-link", "auth.json"), offset: 0 }), refused("not_allowed"));
  await assert.rejects(workspace.answer("git.diff", { cwd: home, path: join(agent, "auth.json") }), refused("not_allowed"));
  const status = await workspace.answer("git.status", { cwd: home });
  assert.ok(status.files.length > 0 && status.files.every((f) => !f.filePath.includes(".pi") && !f.filePath.includes("pi2web-runner")), "Git status leaves them out");
  assert.equal((await workspace.answer("files.text", { path: join(home, "project", "a.txt"), offset: 0 })).content, "hello");
});
