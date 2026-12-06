// The changes view and a submodule (T5.2/1, T14.14): a submodule whose
// checked-out commit moved is listed; git starts no process inside it, so
// the submodule's own config (here a filter driver that leaves a marker)
// never runs. Changes in its work tree are not listed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { getGitStatus } from "./status.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "protocol.file.allow=always", ...args], { cwd, stdio: "pipe", encoding: "utf8" });

test("a moved submodule commit is listed without a git process in the submodule", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p2w-submodule-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lib = join(root, "lib");
  git(root, "init", "-q", "-b", "main", lib);
  writeFileSync(join(lib, "a.txt"), "one\n");
  git(lib, "add", ".");
  git(lib, "commit", "-q", "-m", "one");
  const parent = join(root, "parent");
  git(root, "init", "-q", "-b", "main", parent);
  git(parent, "submodule", "-q", "add", lib, "sm");
  git(parent, "commit", "-q", "-m", "add sm");
  const sm = join(parent, "sm");

  // The trap: the submodule's own filter driver, run by a git status inside it
  // when a file of the same size looks touched and must be hashed.
  const marker = join(root, "marker");
  git(sm, "config", "filter.trap.clean", `touch '${marker}'; cat`);
  const attributes = git(sm, "rev-parse", "--path-format=absolute", "--git-path", "info/attributes").trim();
  mkdirSync(dirname(attributes), { recursive: true });
  writeFileSync(attributes, "*.txt filter=trap\n");
  const touch = (text: string) => {
    writeFileSync(join(sm, "a.txt"), text);
    utimesSync(join(sm, "a.txt"), new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
  };
  touch("uno\n");

  // Only the work tree changed: nothing to list, and nothing ran inside.
  assert.deepEqual((await getGitStatus(parent)).files, []);
  assert.equal(existsSync(marker), false);

  // A new commit checked out in the submodule: listed as a change of `sm`.
  git(sm, "-c", "filter.trap.clean=cat", "commit", "-q", "-am", "two");
  const status = await getGitStatus(parent);
  assert.deepEqual(status.files.map((f) => [f.filePath, f.status]), [[sm, "modified"]]);
  assert.equal(existsSync(marker), false);

  // The trap is real: a status that enters the submodule runs it.
  touch("dos\n");
  git(parent, "status", "--porcelain", "--ignore-submodules=none");
  assert.equal(existsSync(marker), true);
});
