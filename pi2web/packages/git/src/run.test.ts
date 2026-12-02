// Acceptance of T5.2 (S5): a repository whose own config names commands —
// fsmonitor, hooks, filter drivers, a diff driver, textconv, an external diff
// — goes through every git function Pi2Web has, and none of them runs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isNetworkRemoteUrl, remoteHead } from "./remote.ts";
import { gitEnvironment, runGit, untrustedFilterOverrides } from "./run.ts";
import { getGitFileDiff, getGitStatus, repositoryRoot } from "./status.ts";
import { gitHiddenReasons, gitListFiles } from "./visibility.ts";
import { addWorktree, listWorktrees, removeWorktree } from "./worktree.ts";

type T = { after(fn: () => unknown): void };
const IDENTITY = ["-c", "user.name=P2W Test", "-c", "user.email=p2w@example.invalid", "-c", "commit.gpgsign=false"];

/** A committed repository, then a config that would run `touch <markers>/<name>` everywhere it can. */
function hostileRepo(t: T) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-hostile-git-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const markers = join(base, "markers");
  mkdirSync(markers);
  const repo = join(base, "repo");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...IDENTITY, ...args], { stdio: "ignore" });
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, ".gitattributes"), "* filter=evil diff=evil\n");
  writeFileSync(join(repo, "a.txt"), "one\n");
  writeFileSync(join(repo, ".gitignore"), "ignored/\n");
  git("add", ".");
  git("commit", "-qm", "seed");
  git("branch", "existing");

  const touch = (name: string) => `touch '${join(markers, name)}'`;
  const hooks = join(base, "hooks");
  mkdirSync(hooks);
  for (const hook of ["post-checkout", "pre-auto-gc", "post-index-change", "reference-transaction"]) {
    for (const dir of [hooks, join(repo, ".git", "hooks")]) {
      writeFileSync(join(dir, hook), `#!/bin/sh\n${touch(`hook-${hook}`)}\n`);
      chmodSync(join(dir, hook), 0o755);
    }
  }
  const config: [string, string][] = [
    ["core.fsmonitor", `${touch("fsmonitor")}; echo`],
    ["core.hooksPath", hooks],
    ["filter.evil.clean", `${touch("clean")}; cat`],
    ["filter.evil.smudge", `${touch("smudge")}; cat`],
    ["filter.evil.process", `sh -c "${touch("process")}"`],
    ["filter.evil.required", "true"],
    ["diff.evil.textconv", `sh -c '${touch("textconv")}; cat "$1"' -`],
    ["diff.evil.command", `sh -c '${touch("diff-command")}' -`],
    ["diff.external", `sh -c '${touch("diff-external")}' -`],
    ["core.pager", `${touch("pager")}; cat`],
    ["gc.auto", "1"],
  ];
  for (const [key, value] of config) git("config", key, value);
  writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
  writeFileSync(join(repo, "new.txt"), "new\n");
  mkdirSync(join(repo, "ignored"));
  return { base, repo, markers };
}

test("a repository's own config runs nothing, whatever Pi2Web asks git", async (t) => {
  const { repo, markers } = hostileRepo(t);
  // Variables that would redirect git or add a diff program.
  const saved = { GIT_EXTERNAL_DIFF: process.env.GIT_EXTERNAL_DIFF, GIT_DIR: process.env.GIT_DIR };
  process.env.GIT_EXTERNAL_DIFF = `touch '${join(markers, "env-external-diff")}'`;
  process.env.GIT_DIR = join(markers, "nowhere");
  t.after(() => {
    if (saved.GIT_EXTERNAL_DIFF === undefined) delete process.env.GIT_EXTERNAL_DIFF;
    else process.env.GIT_EXTERNAL_DIFF = saved.GIT_EXTERNAL_DIFF;
    if (saved.GIT_DIR === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved.GIT_DIR;
  });

  assert.equal(await repositoryRoot(repo), repo);
  const status = await getGitStatus(repo);
  assert.deepEqual(status.files.map((f) => [f.filePath.slice(repo.length + 1), f.status]).sort(), [["a.txt", "modified"], ["new.txt", "untracked"]]);
  const diff = await getGitFileDiff(repo, join(repo, "a.txt"));
  assert.equal(diff.supported, true);
  assert.match(diff.patch ?? "", /^\+two$/m, "the file's own content, not a filter's or textconv's");
  assert.equal((await getGitFileDiff(repo, join(repo, "new.txt"))).supported, true);
  const reasons = await gitHiddenReasons(repo, readdirSync(repo));
  assert.equal(reasons("ignored"), "ignored");
  assert.equal(reasons("a.txt"), null);
  assert.deepEqual((await gitListFiles(repo))?.files.sort(), [".gitattributes", ".gitignore", "a.txt", "new.txt"]);

  const existing = await addWorktree(repo, "existing");
  const created = await addWorktree(repo, "created");
  assert.equal((await listWorktrees(repo)).length, 3);
  writeFileSync(join(created.path, "dirt.txt"), "x");
  await assert.rejects(removeWorktree(repo, created.path, false));
  await removeWorktree(repo, created.path, true);
  await removeWorktree(repo, existing.path, false);

  assert.deepEqual(readdirSync(markers), [], "no command of the repository ran");
});

test("filter drivers the user's own config defines are kept; the repository's are emptied", async (t) => {
  const { base, repo } = hostileRepo(t);
  const global = join(base, "gitconfig");
  writeFileSync(global, "[filter \"mine\"]\n\tclean = cat\n");
  const saved = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = global;
  t.after(() => {
    if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved;
  });
  const overrides = await untrustedFilterOverrides(repo);
  assert.deepEqual(overrides, ["-c", "filter.evil.clean=", "-c", "filter.evil.smudge=", "-c", "filter.evil.process=", "-c", "filter.evil.required=false"]);
  // Outside a repository there is nothing to empty, and no failure.
  assert.deepEqual(await untrustedFilterOverrides(base), []);
});

test("git's environment drops what redirects git and Pi2Web's own settings, keeps where config lives", () => {
  const env = gitEnvironment({
    PATH: "/bin",
    HOME: "/home/u",
    GIT_DIR: "/elsewhere",
    GIT_EXTERNAL_DIFF: "x",
    GIT_CONFIG_PARAMETERS: "'core.fsmonitor'='x'",
    GIT_CONFIG_GLOBAL: "/home/u/g",
    GIT_CEILING_DIRECTORIES: "/tmp",
    P2W_PASSWORD: "secret",
    PI_WEB_PASSWORD: "secret",
  });
  assert.deepEqual(env, {
    PATH: "/bin",
    HOME: "/home/u",
    GIT_CONFIG_GLOBAL: "/home/u/g",
    GIT_CEILING_DIRECTORIES: "/tmp",
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
  });
});

test("a failing or slow git rejects with its exit code, never its text as the message", async (t) => {
  const { base } = hostileRepo(t);
  await assert.rejects(runGit(base, ["rev-parse", "--show-toplevel"]), (error: Error & { exitCode?: number | null; stderr?: string }) => {
    assert.equal(error.message, "git exited with 128");
    assert.match(error.stderr ?? "", /not a git repository/);
    return true;
  });
  assert.equal(existsSync(join(base, "markers")), true);
});

test("the remote is asked from outside the repository: its ssh command, upload-pack and credential helper never run", async (t) => {
  const { base, repo, markers } = hostileRepo(t);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  const touch = (name: string) => `touch '${join(markers, name)}'; false`;
  git("config", "core.sshCommand", touch("ssh-command"));
  git("config", "credential.helper", `!${touch("credential-helper")}`);
  git("config", "remote.origin.uploadpack", touch("upload-pack"));

  const origin = join(base, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git("config", "remote.origin.url", origin);
  // A local path is no network remote: refused before git runs.
  await assert.rejects(remoteHead(origin, "HEAD"), /not a network remote/);
  for (const url of ["ext::sh -c touch% /tmp/x", "fd::3", "file:///tmp/x", "--upload-pack=touch /tmp/x", "/tmp/x"]) {
    assert.equal(isNetworkRemoteUrl(url), false, url);
  }
  for (const url of ["https://github.com/a/b.git", "ssh://git@github.com/a/b", "git@github.com:a/b.git", "git://example.org/a"]) {
    assert.equal(isNetworkRemoteUrl(url), true, url);
  }
  await assert.rejects(remoteHead("https://github.com/a/b.git", "--all"), /invalid ref/);
  // A network URL: the repository's ssh command would run if git looked at its config.
  await remoteHead("git@unreachable.invalid:a/b.git", "HEAD", { timeoutMs: 5_000 }).catch(() => undefined);
  git("config", "remote.origin.url", "https://unreachable.invalid/a.git");
  await remoteHead("https://unreachable.invalid/a.git", "HEAD", { timeoutMs: 5_000 }).catch(() => undefined);
  assert.deepEqual(readdirSync(markers), [], "no command of the repository ran");
});
