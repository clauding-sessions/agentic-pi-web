// The one way Pi2Web runs git (S5). A repository is content from anywhere (a
// clone, an archive, a folder an agent wrote), and its `.git/config` can name
// programs git runs on its own: `core.fsmonitor` on every index read, hooks,
// an external diff, a text conversion, a pager. Every call therefore turns
// those off on the command line, which outranks every config file, and runs
// with an environment that cannot point git somewhere else. Commands that
// diff add `--no-ext-diff --no-textconv` themselves (T5.2).
import { execFile } from "node:child_process";

/** Options before the subcommand; `-c` on the command line wins over every config file. */
export const HARDENED_GIT_OPTIONS: readonly string[] = [
  "-c", "core.fsmonitor=false",
  "-c", "core.hooksPath=/dev/null",
  "-c", "core.untrackedCache=false",
  "-c", "protocol.allow=never", // no fetch, not even a partial clone's lazy one
  "--no-pager",
];

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * `GIT_*` variables that only choose which config files git reads and where it
 * stops looking for a repository. Every other one goes: it could name another
 * repository or index (`GIT_DIR`, `GIT_WORK_TREE`, as a server started from a
 * git hook inherits), add config (`GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_COUNT`),
 * or a program (`GIT_EXTERNAL_DIFF`, `GIT_SSH_COMMAND`, `GIT_EXEC_PATH`).
 */
const KEPT_GIT_VARIABLES = new Set(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM", "GIT_CEILING_DIRECTORIES"]);

/**
 * The environment git runs with: the caller's (already without Pi2Web's own
 * settings) minus the `GIT_*` variables above. No prompts, no optional locks
 * (a status must not rewrite the index while pi edits), C messages.
 */
export function gitEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (!key.startsWith("GIT_") || KEPT_GIT_VARIABLES.has(key)) env[key] = value;
  }
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
}

export interface GitRunOptions {
  env: NodeJS.ProcessEnv;
  input?: string;
  /** Exit codes that are answers, not failures (`check-ignore` exits 1 for "nothing ignored"). */
  okExitCodes?: readonly number[];
  timeoutMs?: number;
  maxBuffer?: number;
}

/**
 * Runs `git -C <directory> <hardened options> <args>`; the output, or null
 * when git is missing, fails, times out or prints too much. Arguments are an
 * array, never a shell line; paths go after `--` or through stdin.
 */
export function runGit(directory: string, args: readonly string[], options: GitRunOptions): Promise<string | null> {
  const okExitCodes = options.okExitCodes ?? [0];
  return new Promise((resolve) => {
    const child = execFile(
      "git",
      ["-C", directory, ...HARDENED_GIT_OPTIONS, ...args],
      {
        env: gitEnv(options.env),
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
        killSignal: "SIGKILL",
        windowsHide: true,
      },
      (error, stdout) => {
        const exitCode = error ? (typeof error.code === "number" ? error.code : null) : 0;
        resolve(exitCode !== null && okExitCodes.includes(exitCode) ? stdout : null);
      },
    );
    // Outside a repository git exits without reading its input.
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input ?? "");
  });
}
