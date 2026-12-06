// Every git call Pi2Web makes goes through `runGit` (S5, PLAN §8 E19). A
// repository is foreign input: its `.git/config` (a downloaded archive, a
// folder the agent made) can name commands git runs on its own: an fsmonitor
// hook when the index is read, hooks on checkout, filter drivers when content
// is compared or checked out, diff drivers and textconv. None of them runs:
// - `core.fsmonitor=false`, `core.hooksPath=/dev/null`, no auto gc/maintenance;
// - filter drivers that config outside the user's own (system, global) names
//   are emptied for the commands that can run them (`filters: true`);
// - diffs with `--no-ext-diff --no-textconv`; submodules are not entered
//   (`--ignore-submodules=dirty`: their commits only), since a submodule has
//   its own config;
// - the environment loses the `GIT_*` variables that redirect or add to
//   what git does (`GIT_DIR`, `GIT_EXTERNAL_DIFF`, `GIT_CONFIG_PARAMETERS`)
//   and Pi2Web's own; no prompts, no optional locks, messages in C.
// Arguments are an array, never a shell; a value a caller passes after `--`.
import { execFile } from "node:child_process";

export const HARDENING = [
  "--no-pager",
  "-c", "core.fsmonitor=false",
  "-c", "core.hooksPath=/dev/null",
  "-c", "gc.auto=0",
  "-c", "maintenance.auto=false",
] as const;

/** Scopes whose config is the user's own; anything else may come with the repository. */
const TRUSTED_SCOPES = new Set(["system", "global"]);

export class GitError extends Error {
  /** git's exit code; null when it did not run to the end (missing, killed, timed out). */
  readonly exitCode: number | null;
  /** git's own message, for the server log and for matching known refusals; never sent to a client as is. */
  readonly stderr: string;
  constructor(exitCode: number | null, stderr: string) {
    super(exitCode === null ? "git did not finish" : `git exited with ${exitCode}`);
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export interface GitOptions {
  /** Text for git's stdin. */
  input?: string;
  timeoutMs?: number;
  maxBuffer?: number;
  /** Exit codes that are answers, not failures (check-ignore's 1). */
  okExitCodes?: readonly number[];
  /** The command may run filter drivers (status, diff, checkout): empty the repository's own. */
  filters?: boolean;
  signal?: AbortSignal;
  /** Variables set after the cleaning: a workflow Git node's token header (`GIT_CONFIG_*`), never the repository's. */
  env?: Readonly<Record<string, string>>;
}

// Where the user's own config is, and where git stops looking for a repository:
// the server's environment is the user's, and these move nothing to a repository.
const KEPT_GIT_VARIABLES = new Set(["GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CEILING_DIRECTORIES"]);

/** The environment git runs with: the server's without `GIT_*` (but where config lives) and Pi2Web's settings. */
export function gitEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if ((key.startsWith("GIT_") && !KEPT_GIT_VARIABLES.has(key)) || key.startsWith("P2W_") || key.startsWith("PI_WEB_")) continue;
    env[key] = value;
  }
  return { ...env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
}

function spawnGit(cwd: string, args: readonly string[], options: GitOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      ["-C", cwd, ...HARDENING, ...args],
      {
        timeout: options.timeoutMs ?? 10_000,
        maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
        env: { ...gitEnvironment(), ...options.env },
        encoding: "utf8",
        killSignal: "SIGKILL",
        ...(options.signal ? { signal: options.signal } : {}),
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const code = typeof error.code === "number" ? error.code : null;
        if (code !== null && !error.killed && options.okExitCodes?.includes(code)) return resolve(stdout);
        reject(new GitError(error.killed ? null : code, String(stderr).slice(0, 4000)));
      },
    );
    // Outside a repository git may exit without reading its input.
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input ?? "");
  });
}

/**
 * The `-c` arguments that empty every filter driver config outside system and
 * global scope defines. Reading config runs nothing.
 */
export async function untrustedFilterOverrides(cwd: string): Promise<string[]> {
  const out = await spawnGit(cwd, ["config", "--show-scope", "--null", "--get-regexp", "^filter\\."], { okExitCodes: [1] }).catch(() => "");
  const names = new Set<string>();
  const records = out.split("\0");
  for (let i = 0; i + 1 < records.length; i += 2) {
    const scope = records[i] ?? "";
    const key = (records[i + 1] ?? "").split("\n", 1)[0] ?? "";
    const match = /^filter\.(.+)\.[^.]+$/.exec(key);
    if (match?.[1] && !TRUSTED_SCOPES.has(scope)) names.add(match[1]);
  }
  // Not required either: a required driver that does nothing is a failure, the content passes as it is.
  return [...names].flatMap((name) => [...["clean", "smudge", "process"].flatMap((key) => ["-c", `filter.${name}.${key}=`]), "-c", `filter.${name}.required=false`]);
}

/** Runs git in `cwd`, hardened. Rejects with a GitError when git fails. */
export async function runGit(cwd: string, args: readonly string[], options: GitOptions = {}): Promise<string> {
  const filters = options.filters ? await untrustedFilterOverrides(cwd) : [];
  return spawnGit(cwd, [...filters, ...args], options);
}
