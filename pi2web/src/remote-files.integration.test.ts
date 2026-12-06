/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// T12.4/3 acceptance: a remote PC's allowed folder is changed through the same
// routes as a local one. The orchestrator is the whole app; the PC a runner
// with protocol 1.6. New folder, rename, upload (in chunks, with the conflict
// answer), delete, the `@` menu's files, the DOCX preview and Git worktrees;
// nothing outside the allowed folder, and each change in the PC's audit log.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { minimalDocx } from "@pi2web/files/testing";
import { LIMITS } from "@pi2web/remote-protocol";
import { skipWithoutPi as skip } from "@pi2web/server/testing";
import { json, remotePcApp } from "./remote.test-support.ts";

const url = (path: string, query: string) => `/api/files${path.split("/").map(encodeURIComponent).join("/")}?${query}`;

function upload(files: { path: string; bytes: Uint8Array | string }[]): FormData {
  const form = new FormData();
  for (const file of files) {
    form.append("files", new Blob([typeof file.bytes === "string" ? file.bytes : Buffer.from(file.bytes)]), file.path.split("/").pop());
    form.append("paths", file.path);
  }
  return form;
}

test("a remote PC's folder: new folder, rename, upload, delete, @ index, DOCX preview, worktrees", { skip, timeout: 120_000 }, async (t) => {
  const { call, raw, deviceId, project, root } = await remotePcApp(t, {
    beforeRunner: ({ project }) => {
      const repo = join(project, "repo");
      mkdirSync(repo);
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, stdio: "ignore" });
      git("init", "-q", "-b", "main");
      writeFileSync(join(repo, "README.md"), "# Repo\n");
      git("add", ".");
      git("commit", "-q", "-m", "init");
      writeFileSync(join(project, "letter.docx"), minimalDocx("Hello from the PC"));
    },
  });
  const cwd = `/@remote/${deviceId}${project}`;

  // New folder and a rename in place; a move to another PC's path is refused.
  const made = await json(call(url(cwd, "type=mkdir"), { name: "docs" }));
  assert.equal(made.path, `${cwd}/docs`);
  assert.equal(existsSync(join(project, "docs")), true);
  const renamed = await json(call(url(made.path, "type=move"), { destination: cwd, name: "notes" }));
  assert.equal(renamed.path, `${cwd}/notes`);
  assert.equal((await call(url(renamed.path, "type=move"), { destination: "/tmp", name: "x" })).status, 400);
  assert.equal((await call(url(`/@remote/${deviceId}/etc`, "type=mkdir"), { name: "x" })).status, 403);

  // Upload: a file larger than one chunk, a folder's file; an existing one is a conflict until replaced or skipped.
  const big = Buffer.alloc(LIMITS.readChunkBytes * 2 + 17, 7);
  const first = await raw(url(renamed.path, "type=upload"), { method: "POST", body: upload([{ path: "big.bin", bytes: big }, { path: "sub/a.txt", bytes: "a" }]) });
  assert.deepEqual(await json(first), { uploaded: ["big.bin", "sub/a.txt"], skipped: [], errors: [] });
  assert.deepEqual(readFileSync(join(project, "notes", "big.bin")), big);
  assert.equal(readFileSync(join(project, "notes", "sub", "a.txt"), "utf8"), "a");
  const check = (paths: string[]) => json(call(url(renamed.path, "type=upload-check"), { paths }));
  assert.deepEqual(await check(["sub/a.txt", "new.txt"]), { conflicts: ["sub/a.txt"], nonReplaceable: [] });
  assert.deepEqual(await check(["sub"]), { conflicts: ["sub"], nonReplaceable: ["sub"] });
  const again = () => upload([{ path: "sub/a.txt", bytes: "b" }, { path: "c.txt", bytes: "c" }]);
  const conflict = await raw(url(renamed.path, "type=upload"), { method: "POST", body: again() });
  assert.equal(conflict.status, 409);
  assert.deepEqual((await json(conflict)).conflicts, ["sub/a.txt"]);
  assert.equal(existsSync(join(project, "notes", "c.txt")), false);
  const skipped = await json(raw(url(renamed.path, "type=upload&conflict=skip"), { method: "POST", body: again() }));
  assert.deepEqual(skipped, { uploaded: ["c.txt"], skipped: ["sub/a.txt"], errors: [] });
  await raw(url(renamed.path, "type=upload&conflict=overwrite"), { method: "POST", body: again() });
  assert.equal(readFileSync(join(project, "notes", "sub", "a.txt"), "utf8"), "b");
  assert.equal((await call(url(renamed.path, "type=allow-link"), { target: "/etc" })).status, 403);

  // The @ menu: the folder's files, and a search.
  const index = await json(call(`/api/file-index?cwd=${encodeURIComponent(cwd)}`));
  assert.ok(index.files.includes("notes/sub/a.txt"), JSON.stringify(index));
  const found = await json(call(`/api/file-index?cwd=${encodeURIComponent(cwd)}&q=big`));
  assert.ok(found.matches.some((m: any) => m.path === "notes/big.bin"), JSON.stringify(found));

  // Delete; the entry is gone on the PC.
  assert.deepEqual(await json(call(url(renamed.path, "type=delete"), {})), { ok: true });
  assert.equal(existsSync(join(project, "notes")), false);

  // The DOCX preview: the PC's bytes, turned into a page here that runs nothing.
  const meta = await json(call(url(`${cwd}/letter.docx`, "type=meta")));
  assert.equal(meta.previewKind, "docx");
  const preview = await call(url(`${cwd}/letter.docx`, "type=preview"));
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.match(await preview.text(), /Hello from the PC/);

  // Worktrees: `<repo>-worktrees` lies in the allowed folder; one with changes is removed only with force.
  const repo = `${cwd}/repo`;
  const listing = await json(call(`/api/worktrees?cwd=${encodeURIComponent(repo)}`));
  assert.deepEqual([listing.isGit, listing.projectRoot, listing.currentWorktreePath], [true, repo, repo]);
  const created = await json(call("/api/worktrees", { cwd: repo, branch: "feature" }));
  assert.deepEqual(created, { path: `${cwd}/repo-worktrees/feature`, branch: "feature" });
  const listed = await json(call(`/api/worktrees?cwd=${encodeURIComponent(created.path)}`));
  // The worktree groups under its repository, as a local one does.
  assert.deepEqual(listed.worktrees.map((w: any) => w.path), [repo, created.path]);
  assert.deepEqual([listed.isTopLevel, listed.projectRoot, listed.currentWorktreePath], [true, repo, created.path]);
  assert.equal((await json(call("/api/cwd/validate", { cwd: created.path }))).projectRoot, repo);
  const sub = await json(call(`/api/worktrees?cwd=${encodeURIComponent(`${cwd}/repo-worktrees`)}`));
  assert.deepEqual([sub.isTopLevel, sub.projectRoot], [false, `${cwd}/repo-worktrees`]);
  writeFileSync(join(project, "repo-worktrees", "feature", "change.txt"), "x");
  const dirty = await call("/api/worktrees", { cwd: repo, path: created.path }, "DELETE");
  assert.equal(dirty.status, 409);
  assert.equal((await json(dirty)).code, "dirty");
  assert.deepEqual(await json(call("/api/worktrees", { cwd: repo, path: created.path, force: true }, "DELETE")), { success: true });
  assert.equal(existsSync(join(project, "repo-worktrees", "feature")), false);

  // The PC's audit log names each change.
  const audit = readFileSync(join(root, "pc", "runner", "audit.jsonl"), "utf8");
  for (const event of ["files.mkdir", "files.move", "files.upload", "files.delete", "worktree.add", "worktree.remove"]) assert.match(audit, new RegExp(`"${event.replace(".", "\\.")}"`), event);
});
