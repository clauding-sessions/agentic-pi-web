// S5: a repository's own configuration runs nothing through Pi2Web's git.
// Each case plants a command that would leave a marker file, then runs the
// git commands Pi2Web uses; the marker must not appear.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gitEnvironment, repositoryFilterDrivers, runGit } from "./run.ts";

const plainGit = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, env: gitEnvironment(process.env, false) }).toString();

function repo(t: { after(fn: () => void): void }): { dir: string; marker: (name: string) => string } {
  const dir = mkdtempSync(join(tmpdir(), "p2w-git-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  plainGit(dir, "init", "-q");
  writeFileSync(join(dir, "f.txt"), "one\n");
  plainGit(dir, "add", ".");
  plainGit(dir, "commit", "-qm", "init");
  return { dir, marker: (name) => join(dir, name) };
}

/** Same size, other stat: git must read the content again (through the clean filter) to tell. */
function touchChanged(dir: string): void {
  writeFileSync(join(dir, "f.txt"), "two\n");
  utimesSync(join(dir, "f.txt"), new Date(2000, 0, 1), new Date(2000, 0, 1));
}

const reads = [
  ["status", "--porcelain=v1", "-z"],
  ["diff", "--no-ext-diff", "--no-textconv", "HEAD"],
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  ["check-ignore", "--no-index", "--stdin"],
];

test("core.fsmonitor in the repository's config never runs", async (t) => {
  const { dir, marker } = repo(t);
  plainGit(dir, "config", "core.fsmonitor", `touch ${marker("FSMONITOR")}; false`);
  touchChanged(dir);
  for (const args of reads) await runGit(dir, args, { input: "f.txt\n", readOnly: true });
  assert.equal(existsSync(marker("FSMONITOR")), false);
  // The same commands without the hardening do run it: the test plants a working hook.
  plainGit(dir, "status");
  assert.equal(existsSync(marker("FSMONITOR")), true);
});

test("a filter driver the repository defines never runs, even named with `=`", async (t) => {
  const { dir, marker } = repo(t);
  writeFileSync(join(dir, ".gitattributes"), "* filter=a=b\n");
  plainGit(dir, "config", "filter.a=b.clean", `sh -c 'touch ${marker("CLEAN")}; cat'`);
  plainGit(dir, "config", "filter.a=b.smudge", `sh -c 'touch ${marker("SMUDGE")}; cat'`);
  plainGit(dir, "config", "filter.a=b.required", "true");
  assert.deepEqual(await repositoryFilterDrivers(dir), ["a=b"]);
  touchChanged(dir);
  for (const args of reads) {
    const result = await runGit(dir, args, { input: "f.txt\n", readOnly: true });
    assert.notEqual(result.code, null, `${args[0]} ran`);
  }
  const status = await runGit(dir, ["status", "--porcelain=v1"], { readOnly: true });
  assert.match(status.stdout, /f\.txt/);
  assert.equal(existsSync(marker("CLEAN")), false);
  assert.equal(existsSync(marker("SMUDGE")), false);
  plainGit(dir, "status");
  assert.equal(existsSync(marker("CLEAN")), true, "the planted filter works without the hardening");
});

test("a filter from a file the repository's config includes is found too", async (t) => {
  const { dir } = repo(t);
  writeFileSync(join(dir, "extra.cfg"), '[filter "inc"]\n\tclean = false\n');
  plainGit(dir, "config", "include.path", "../extra.cfg");
  assert.deepEqual(await repositoryFilterDrivers(dir), ["inc"]);
});

test("hooks never run, also for commands that write", async (t) => {
  const { dir, marker } = repo(t);
  writeFileSync(join(dir, ".git", "hooks", "post-checkout"), `#!/bin/sh\ntouch ${marker("HOOK")}\n`, { mode: 0o755 });
  plainGit(dir, "branch", "other");
  const result = await runGit(dir, ["worktree", "add", join(dir, "..", `${dir.split("/").pop()}-wt`), "other"]);
  t.after(() => rmSync(join(dir, "..", `${dir.split("/").pop()}-wt`), { recursive: true, force: true }));
  assert.equal(result.code, 0, result.stderr);
  assert.equal(existsSync(marker("HOOK")), false);
});

test("the environment carries no Pi2Web settings and no GIT_* steering", () => {
  const env = gitEnvironment({ PATH: "/bin", P2W_PASSWORD: "x", GIT_DIR: "/elsewhere", GIT_CONFIG_PARAMETERS: "'core.fsmonitor=x'" }, true);
  assert.equal(env.P2W_PASSWORD, undefined);
  assert.equal(env.GIT_DIR, undefined);
  assert.equal(env.GIT_CONFIG_PARAMETERS, undefined);
  assert.equal(env.GIT_OPTIONAL_LOCKS, "0");
  assert.equal(env.LC_ALL, "C");
});

test("output past the limit stops the run", async (t) => {
  const { dir } = repo(t);
  const result = await runGit(dir, ["log", "--format=%H%n%H%n%H"], { maxBytes: 10, readOnly: true });
  assert.equal(result.truncated, true);
  assert.equal(result.code, null);
});

test("outside a repository git answers with its own exit code", async () => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-nogit-"));
  try {
    const result = await runGit(dir, ["rev-parse", "--show-toplevel"], { readOnly: true, env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } });
    assert.notEqual(result.code, 0);
    assert.notEqual(result.code, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
