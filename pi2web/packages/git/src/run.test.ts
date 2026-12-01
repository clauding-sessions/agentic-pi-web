import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HARDENED_GIT_OPTIONS, gitEnv, runGit } from "./run.ts";

test("git runs without variables that point it elsewhere, but with the config choice", () => {
  const env = gitEnv({ PATH: "/bin", GIT_DIR: "/x/.git", GIT_WORK_TREE: "/x", GIT_CONFIG_PARAMETERS: "'core.fsmonitor=/x'", GIT_CONFIG_COUNT: "1", GIT_EXTERNAL_DIFF: "x", GIT_CONFIG_GLOBAL: "/g", GIT_CEILING_DIRECTORIES: "/c" });
  assert.deepEqual(env, { PATH: "/bin", GIT_CONFIG_GLOBAL: "/g", GIT_CEILING_DIRECTORIES: "/c", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" });
});

test("every call turns off what a repository's config could run", () => {
  const options = HARDENED_GIT_OPTIONS.join(" ");
  for (const setting of ["core.fsmonitor=false", "core.hooksPath=/dev/null", "protocol.allow=never"]) assert.match(options, new RegExp(setting.replace(/\./g, "\\.")));
});

test("a failing or missing repository answers null, not an exception", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-git-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: dir };
  assert.equal(await runGit(dir, ["ls-files"], { env }), null);
  execFileSync("git", ["-C", dir, "init", "-q"]);
  writeFileSync(join(dir, "a"), "");
  assert.equal(await runGit(dir, ["ls-files", "--others"], { env }), "a\n");
  assert.equal(await runGit(join(dir, "missing"), ["status"], { env }), null);
});
