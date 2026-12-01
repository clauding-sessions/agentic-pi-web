// What the tree hides inside a Git work tree. Ported from Pi Web's
// lib/file-tree-visibility.test.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gitEnvironment } from "@pi2web/git";
import { gitHiddenReasons } from "./index.ts";

type T = { after(fn: () => void): void };
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, env: gitEnvironment(process.env, false) }).toString();

function temp(t: T): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "p2w-vis-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function reasons(dir: string): Promise<Record<string, string | null>> {
  const names = readdirSync(dir);
  const reasonOf = await gitHiddenReasons(dir, names);
  return Object.fromEntries(names.sort().map((n) => [n, reasonOf(n)]));
}

function workTree(t: T): string {
  const dir = temp(t);
  git(dir, "init", "-q");
  for (const d of ["build", "node_modules", "logs", "src"]) mkdirSync(join(dir, d));
  writeFileSync(join(dir, ".gitignore"), "logs/\nsecret.env\n*.tmp\n");
  writeFileSync(join(dir, "build", "keep.js"), "");
  writeFileSync(join(dir, "src", "a.ts"), "");
  writeFileSync(join(dir, "secret.env"), "");
  writeFileSync(join(dir, "notes.tmp"), "");
  writeFileSync(join(dir, "new.md"), "");
  writeFileSync(join(dir, ".DS_Store"), "");
  git(dir, "add", ".gitignore", "build/keep.js", "src/a.ts");
  return dir;
}

test("in a work tree Git decides: tracked build/ shown, ignored names hidden whatever they are", async (t) => {
  const dir = workTree(t);
  assert.deepEqual(await reasons(dir), {
    ".DS_Store": "always",
    ".git": "always",
    ".gitignore": null,
    build: null,
    logs: "ignored",
    "new.md": null,
    node_modules: null,
    "notes.tmp": "ignored",
    "secret.env": "ignored",
    src: null,
  });
});

test("an ignored folder with a tracked file inside is shown", async (t) => {
  const dir = workTree(t);
  writeFileSync(join(dir, "logs", "kept.log"), "");
  git(dir, "add", "-f", "logs/kept.log");
  assert.equal((await reasons(dir)).logs, null);
});

test("outside a work tree, and inside an ignored folder with nothing tracked, the name list stands in", async (t) => {
  const plain = temp(t);
  mkdirSync(join(plain, "node_modules"));
  mkdirSync(join(plain, "src"));
  assert.deepEqual(await reasons(plain), { node_modules: "excluded", src: null });
  const dir = workTree(t);
  mkdirSync(join(dir, "logs", "dist"));
  writeFileSync(join(dir, "logs", "x.txt"), "");
  assert.deepEqual(await reasons(join(dir, "logs")), { dist: "excluded", "x.txt": null });
});

test("names reach git literally: glob characters and pathspec magic match only themselves", async (t) => {
  const dir = workTree(t);
  writeFileSync(join(dir, ".gitignore"), "[ab].txt\n");
  writeFileSync(join(dir, "[ab].txt"), "");
  writeFileSync(join(dir, "a.txt"), "");
  writeFileSync(join(dir, ":(glob)x"), "");
  git(dir, "add", "-f", "[ab].txt");
  const r = await reasons(dir);
  assert.equal(r["a.txt"], "ignored", "matched by the pattern, and not tracked");
  assert.equal(r["[ab].txt"], null, "tracked under its literal name");
  assert.equal(r[":(glob)x"], null);
});

test("listing runs no fsmonitor of the repository", async (t) => {
  const dir = workTree(t);
  git(dir, "config", "core.fsmonitor", `touch ${join(dir, "FSMONITOR")}; false`);
  await reasons(dir);
  assert.equal(existsSync(join(dir, "FSMONITOR")), false);
});
