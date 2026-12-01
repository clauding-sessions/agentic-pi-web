// The one way Pi2Web runs git (S5). A project folder is untrusted: its
// `.git/config` can name programs git runs on its own (an fsmonitor hook on
// every index read, hooks on checkout, clean/smudge filters on status and
// diff, external diff and textconv drivers). Every call here switches those
// off, so asking git about a folder never executes anything the folder chose.
//
// - `core.fsmonitor=false`, `core.hooksPath=/dev/null` on every call;
// - filter drivers: each one the repository's config defines is emptied for
//   the call (`filter.<name>.clean=` and so on), which git treats as none;
// - diffs always with `--no-ext-diff --no-textconv` (callers add them, see diff);
// - the environment without the server's settings and without the `GIT_*`
//   variables that point git at other directories, inject config or name
//   programs (only where git finds its config and where discovery stops is
//   kept), with `LC_ALL=C` (stable messages), no terminal prompt and no
//   optional index writes.
import { execFile } from "node:child_process";

export const HARDENING = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"] as const;

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;
// A filter driver's name as git's config parser allows it in a section's subsection.
const DRIVER_NAME = /^[^\0\n]{1,200}$/;
// The user's own setup for where git reads config and stops looking for a repository.
const KEPT_GIT_VARIABLES = new Set([
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
]);

export interface GitOptions {
  input?: string;
  timeoutMs?: number;
  maxBuffer?: number;
  /** Exit codes that count as an answer (check-ignore exits 1 when nothing matches). */
  okCodes?: readonly number[];
  signal?: AbortSignal;
  /** Empty every filter driver first: for anything that reads work tree files (status, diff, checkout). */
  neutralizeFilters?: boolean;
  env?: NodeJS.ProcessEnv;
}

export type GitResult =
  | { ok: true; code: number; stdout: string; stderr: string }
  /** `spawn`: git could not run (missing, out of resources); `timeout`: killed; `exit`: git said no; `aborted`: the caller left. */
  | { ok: false; reason: "spawn" | "timeout" | "exit" | "aborted"; code: number | null; stdout: string; stderr: string };

/** The environment of a git child: the server's minus Pi2Web's own and git's steering variables. */
export function gitEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (key.startsWith("P2W_") || key.startsWith("PI_WEB_") || (key.startsWith("GIT_") && !KEPT_GIT_VARIABLES.has(key))) continue;
    env[key] = value;
  }
  return { ...env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
}

function exec(cwd: string, args: readonly string[], options: GitOptions): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = execFile(
      "git",
      ["-C", cwd, ...args],
      {
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
        env: options.env ?? gitEnvironment(),
        killSignal: "SIGKILL",
        encoding: "utf8",
        ...(options.signal ? { signal: options.signal } : {}),
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ ok: true, code: 0, stdout, stderr });
        const code = typeof error.code === "number" ? error.code : null;
        if (code !== null && (options.okCodes ?? [0]).includes(code)) return resolve({ ok: true, code, stdout, stderr });
        // Classified by what happened to the process, never by git's message text.
        const reason = error.name === "AbortError" ? "aborted" : error.killed ? "timeout" : code === null ? "spawn" : "exit";
        resolve({ ok: false, reason, code, stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
    // Outside a repository git may exit without reading its input.
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input ?? "");
  });
}

/**
 * `-c` options that empty every filter driver the folder's git config defines;
 * null when that cannot be done (the config does not read, or a driver's name
 * cannot be written as a `-c` key), and then the caller must not run git.
 */
export async function filterOverrides(cwd: string, options: Pick<GitOptions, "env" | "signal"> = {}): Promise<string[] | null> {
  // Reading config runs nothing. Exit 1: no filter is defined. Outside a
  // repository this lists the global config's drivers, emptied as well.
  const result = await exec(cwd, [...HARDENING, "config", "-z", "--name-only", "--get-regexp", "^filter\\."], { ...options, okCodes: [0, 1] });
  if (!result.ok) return null;
  const drivers = new Set<string>();
  for (const key of result.stdout.split("\0")) {
    if (!key) continue;
    // `filter.<name>.<variable>`; the name may contain dots, but `-c` splits at the first `=`.
    const name = key.slice("filter.".length, key.lastIndexOf("."));
    if (!key.startsWith("filter.") || !DRIVER_NAME.test(name) || name.includes("=")) return null;
    drivers.add(name);
  }
  return [...drivers].flatMap((name) =>
    ["clean", "smudge", "process"].flatMap((variable) => ["-c", `filter.${name}.${variable}=`]).concat("-c", `filter.${name}.required=false`),
  );
}

/** Runs `git -C cwd <hardening> args`. Arguments are an array: no shell, ever. */
export async function runGit(cwd: string, args: readonly string[], options: GitOptions = {}): Promise<GitResult> {
  const filters = options.neutralizeFilters ? await filterOverrides(cwd, options) : [];
  // Fail closed: a filter we could not switch off would run.
  if (filters === null) return { ok: false, reason: "exit", code: null, stdout: "", stderr: "" };
  return exec(cwd, [...HARDENING, ...filters, ...args], options);
}
