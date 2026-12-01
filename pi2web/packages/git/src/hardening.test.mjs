// Acceptance of T5.2 (S5): a repository whose .git/config names programs
// (an fsmonitor hook, hooks, clean/smudge/process filters, an external diff,
// a textconv driver) is asked everything Pi2Web asks git, and nothing runs.
// The control at the start shows each trap fires for plain git.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getGitFileDiff, getGitStatus } from "./changes.ts";
import { listGitFiles } from "./ls-files.ts";
import { filterOverrides, gitEnvironment, runGit } from "./run.ts";
import { fileTreeHiddenReasons } from "./visibility.ts";
import { addWorktree, listWorktrees, removeWorktree } from "./worktree.ts";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p2w-git-hardening-")));
fs.writeFileSync(path.join(base, "gitconfig"), "");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_CONFIG_GLOBAL = path.join(base, "gitconfig");
process.env.GIT_CEILING_DIRECTORIES = base;
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const marks = path.join(base, "marks");
fs.mkdirSync(marks);
const ran = () => fs.readdirSync(marks).sort();
const clear = () => {
  for (const name of fs.readdirSync(marks)) fs.rmSync(path.join(marks, name));
};

/** A script that leaves a mark named `name` and passes its input through (a working filter). */
function trap(name) {
  const script = path.join(base, `${name}.sh`);
  fs.writeFileSync(script, `#!/bin/sh\ntouch '${path.join(marks, name)}'\ncat\n`, { mode: 0o755 });
  return script;
}

function trappedRepo() {
  const repo = path.join(base, `repo-${Math.random().toString(36).slice(2)}`);
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "pipe" });
  fs.mkdirSync(repo);
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
  fs.writeFileSync(path.join(repo, ".gitattributes"), "*.txt filter=evil diff=tc\n");
  git("add", ".");
  git("commit", "-qm", "seed");
  // Set after the commit, so seeding ran none of them.
  git("config", "core.fsmonitor", trap("fsmonitor"));
  git("config", "filter.evil.clean", trap("clean"));
  git("config", "filter.evil.smudge", trap("smudge"));
  git("config", "filter.evil.required", "true");
  git("config", "filter.other.process", trap("process"));
  git("config", "diff.external", trap("external-diff"));
  git("config", "diff.tc.textconv", trap("textconv"));
  fs.mkdirSync(path.join(repo, ".git", "info"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".git", "info", "attributes"), "*.md filter=other\n");
  for (const hook of ["post-checkout", "pre-commit", "reference-transaction"]) {
    fs.writeFileSync(path.join(repo, ".git", "hooks", hook), `#!/bin/sh\ntouch '${path.join(marks, hook)}'\n`, { mode: 0o755 });
  }
  // A modified tracked file whose size stays the same (git must read it), and new files.
  fs.writeFileSync(path.join(repo, "a.txt"), "two\n");
  fs.writeFileSync(path.join(repo, "b.txt"), "new\n");
  fs.writeFileSync(path.join(repo, "c.md"), "# c\n");
  return repo;
}

test("control: plain git runs the repository's programs", () => {
  const repo = trappedRepo();
  clear();
  spawnSync("git", ["-C", repo, "status"], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "diff"], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "worktree", "add", "-b", "control", path.join(base, "control-wt")], { stdio: "ignore" });
  const fired = ran();
  for (const name of ["fsmonitor", "clean", "external-diff", "post-checkout", "smudge"]) assert.ok(fired.includes(name), `${name} fires without hardening: ${fired}`);
});

test("status, diff, the file tree, the @ index and worktrees run nothing the repository configures", async () => {
  const repo = trappedRepo();
  clear();

  const status = await getGitStatus(repo);
  assert.deepEqual(status.files.map((f) => [path.basename(f.filePath), f.status]).sort(), [["a.txt", "modified"], ["b.txt", "untracked"], ["c.md", "untracked"]]);
  const diff = await getGitFileDiff(repo, path.join(repo, "a.txt"));
  assert.equal(diff.supported, true);
  assert.match(diff.patch, /^-one$/m);
  assert.match(diff.patch, /^\+two$/m);
  assert.equal((await getGitFileDiff(repo, path.join(repo, "b.txt"))).supported, true);
  const hidden = await fileTreeHiddenReasons(repo, fs.readdirSync(repo));
  assert.equal(hidden("a.txt"), null);
  assert.deepEqual((await listGitFiles(repo, 100)).files.sort(), [".gitattributes", "a.txt", "b.txt", "c.md"]);

  const added = await addWorktree(repo, "feature");
  assert.equal(fs.readFileSync(path.join(added.path, "a.txt"), "utf8"), "one\n", "checked out without the smudge filter");
  assert.equal((await listWorktrees(repo)).length, 2);
  fs.writeFileSync(path.join(added.path, "a.txt"), "dirty\n");
  await assert.rejects(removeWorktree(repo, added.path), { name: "WorktreeDirtyError" });
  await removeWorktree(repo, added.path, true);
  assert.equal(fs.existsSync(added.path), false);

  assert.deepEqual(ran(), [], "nothing the repository configured ran");
});

test("a filter driver whose name cannot be emptied stops git instead of running it", async () => {
  const repo = trappedRepo();
  execFileSync("git", ["-C", repo, "config", "filter.a=b.clean", trap("odd")]);
  assert.equal(await filterOverrides(repo), null);
  clear();
  const result = await runGit(repo, ["status", "--porcelain"], { neutralizeFilters: true });
  assert.equal(result.ok, false);
  assert.deepEqual(ran(), []);
});

test("git's environment keeps no server setting and no variable that points git elsewhere", () => {
  const env = gitEnvironment({
    PATH: "/bin",
    P2W_PASSWORD: "x",
    PI_WEB_PASSWORD: "x",
    GIT_DIR: "/elsewhere/.git",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.fsmonitor",
    GIT_CONFIG_VALUE_0: "/bin/evil",
    GIT_EXTERNAL_DIFF: "/bin/evil",
    GIT_CONFIG_GLOBAL: "/home/u/.gitconfig",
    GIT_CEILING_DIRECTORIES: "/home",
  });
  assert.deepEqual(env, {
    PATH: "/bin",
    GIT_CONFIG_GLOBAL: "/home/u/.gitconfig",
    GIT_CEILING_DIRECTORIES: "/home",
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
  });
});
