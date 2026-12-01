// Every git command Pi2Web runs in a project folder goes through `runGit()`
// (S5). Pi2Web's own git runs outside any session sandbox, while the folder
// is the agent's: whatever a repository configures (a hook, an fsmonitor,
// a filter or diff driver in `.git/config`) must not run. So, on every call:
// - `core.fsmonitor=false`: reading the index would start the configured hook.
// - `core.hooksPath=/dev/null`: no hook runs (`worktree add` runs post-checkout).
// - the clean/smudge/process filters the repository's own config defines are
//   switched off by name: `git status` and `git diff` run a clean filter on a
//   file whose stat changed. The user's global and system filters (Git LFS)
//   stay, they are not the repository's. Through `--config-env`, since a
//   driver's name may hold `=`, which would end the key of a `-c`.
// - submodules are not entered: their configs are not checked.
// - diffs take `--no-ext-diff --no-textconv` (callers add them; see diff.ts).
// Arguments go as an array, never through a shell; the environment drops
// Pi2Web's settings and every `GIT_*` variable that would steer git elsewhere.
import { spawn } from "node:child_process";

export interface GitResult {
  /** git's exit code; null when it did not run to the end (spawn failed, timed out, aborted). */
  code: number | null;
  stdout: string;
  stderr: string;
  /** Output beyond `maxBytes` was cut off and the run stopped. */
  truncated: boolean;
}

export interface GitOptions {
  input?: string;
  timeoutMs?: number;
  /** Output limit (stdout and stderr each); the run stops past it. */
  maxBytes?: number;
  signal?: AbortSignal;
  /** The command only reads: git takes no optional locks (status would refresh the index). */
  readOnly?: boolean;
  env?: NodeJS.ProcessEnv;
}

const BASE_CONFIG = [
  "core.fsmonitor=false",
  "core.hooksPath=/dev/null",
  "submodule.recurse=false",
  "diff.ignoreSubmodules=all",
  "log.showSignature=false",
  "core.pager=cat",
];

// Values for `--config-env` (an environment variable's name, never a value on the command line).
const EMPTY_VAR = "P2W_GIT_EMPTY";
const FALSE_VAR = "P2W_GIT_FALSE";

/** The environment of a git child: the server's without its own settings and without `GIT_*`. */
export function gitEnvironment(base: NodeJS.ProcessEnv, readOnly: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (key.startsWith("P2W_") || key.startsWith("PI_WEB_") || key.startsWith("GIT_")) continue;
    env[key] = value;
  }
  return {
    ...env,
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    [EMPTY_VAR]: "",
    [FALSE_VAR]: "false",
    ...(readOnly ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
  };
}

function spawnGit(cwd: string, args: readonly string[], options: GitOptions): Promise<GitResult> {
  const maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
  return new Promise((resolve) => {
    const child = spawn("git", args, {
      cwd,
      env: gitEnvironment(options.env ?? process.env, options.readOnly ?? false),
      stdio: ["pipe", "pipe", "pipe"],
      timeout: options.timeoutMs ?? 10_000,
      killSignal: "SIGKILL",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    const collect = (chunks: Buffer[], add: (n: number) => number) => (chunk: Buffer) => {
      if (add(chunk.length) > maxBytes) {
        truncated = true;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on("data", collect(out, (n) => (outBytes += n)));
    child.stderr.on("data", collect(err, (n) => (errBytes += n)));
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.input ?? "");
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      resolve({ code: truncated ? null : code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), truncated });
    };
    child.on("error", () => finish(null));
    child.on("close", (code, signal) => finish(signal ? null : code));
  });
}

/** `filter.<name>.<key>` entries the repository's own config (with its includes) defines. */
export async function repositoryFilterDrivers(cwd: string, options: GitOptions = {}): Promise<string[]> {
  const listed = await spawnGit(
    cwd,
    ["-c", "core.fsmonitor=false", "config", "-z", "--show-scope", "--includes", "--name-only", "--get-regexp", "^filter\\."],
    { ...options, readOnly: true, input: "" },
  );
  // `-z`: scope and key, each ended by NUL; a key may hold any character but NUL.
  const fields = listed.stdout.split("\0");
  const names = new Set<string>();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const scope = fields[i];
    const key = fields[i + 1] ?? "";
    if (scope !== "local" && scope !== "worktree") continue;
    const name = /^filter\.([\s\S]+)\.[^.]+$/i.exec(key)?.[1];
    if (name) names.add(name);
  }
  return [...names];
}

/** Runs `git <args>` in `cwd`, hardened as described above. */
export async function runGit(cwd: string, args: readonly string[], options: GitOptions = {}): Promise<GitResult> {
  const filters = await repositoryFilterDrivers(cwd, options);
  const off = filters.flatMap((name) => [
    `--config-env=filter.${name}.clean=${EMPTY_VAR}`,
    `--config-env=filter.${name}.smudge=${EMPTY_VAR}`,
    `--config-env=filter.${name}.process=${EMPTY_VAR}`,
    `--config-env=filter.${name}.required=${FALSE_VAR}`,
  ]);
  return spawnGit(cwd, [...BASE_CONFIG.flatMap((c) => ["-c", c]), ...off, ...args], options);
}
