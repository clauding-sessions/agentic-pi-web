// Which directory entries the file tree lists (from Pi Web's
// lib/file-tree-visibility.ts).
//
// Inside a Git work tree the repository decides: an entry is hidden only when
// Git ignores it, so a tracked `build/` or `dist/` stays browsable. Where Git
// has no view of a directory, a fixed list of conventionally generated names
// stands in for a .gitignore. `.git` and Finder's `.DS_Store` are hidden either
// way. This is visibility only: hidden entries stay readable by their path.
import { runGit } from "./run.ts";

/**
 * Why an entry is left out of the default listing:
 * - `ignored`: the Git work tree ignores it.
 * - `excluded`: the name list, where Git has no view of the directory.
 * - `always`: `.git` and `.DS_Store`, never listed.
 */
export type FileTreeHiddenReason = "ignored" | "excluded" | "always";

const HIDDEN_NAMES = new Set([
  "node_modules", ".git", ".next", "dist", "build", "__pycache__",
  ".turbo", ".cache", "coverage", ".pytest_cache", ".mypy_cache",
  "target", "vendor", ".DS_Store",
]);
const HIDDEN_SUFFIXES = [".pyc"];
const ALWAYS_HIDDEN_NAMES = new Set([".git", ".DS_Store"]);

// The listing waits on git, so a slow one degrades to the name list.
const GIT_TIMEOUT_MS = 5_000;
// Keeps an ls-files command line well below the system's limit.
const MAX_PATHSPEC_CHARS = 16_000;

/** The name-based rule for directories no Git work tree covers. */
export function isHiddenOutsideGit(name: string): boolean {
  return HIDDEN_NAMES.has(name) || HIDDEN_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

async function git(directory: string, args: readonly string[], input?: string, okCodes?: readonly number[]): Promise<string | null> {
  const result = await runGit(directory, args, { timeoutMs: GIT_TIMEOUT_MS, ...(input === undefined ? {} : { input }), ...(okCodes ? { okCodes } : {}) });
  return result.ok ? result.stdout : null;
}

function pathspecBatches(names: readonly string[]): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let size = 0;
  for (const name of names) {
    if (batch.length > 0 && size + name.length + 1 > MAX_PATHSPEC_CHARS) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(name);
    size += name.length + 1;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/** Which of `names` hold something Git tracks (the name or a path below it); null when git fails. */
async function readTrackedNames(directory: string, names: readonly string[]): Promise<Set<string> | null> {
  const tracked = new Set<string>();
  for (const batch of pathspecBatches(names)) {
    // `--literal-pathspecs` keeps `*`, `[id]` and a leading `:(` literal.
    const stdout = await git(directory, ["--literal-pathspecs", "ls-files", "-z", "--cached", "--", ...batch]);
    if (stdout === null) return null;
    for (const record of stdout.split("\0")) if (record) tracked.add(record.split("/", 1)[0] as string);
  }
  return tracked;
}

/**
 * Which of `names` (entries of `directory`) Git ignores. One
 * `check-ignore --no-index` for all names (with the index it scans the whole
 * index per name), then one `ls-files`: a matched name that holds something
 * tracked is shown after all. Null when Git has no view of `directory`:
 * outside a work tree, on failure or timeout, and when `directory` itself is
 * ignored with nothing tracked below it.
 */
export async function readGitIgnoredNames(directory: string, names: readonly string[]): Promise<Set<string> | null> {
  // `./` keeps a name such as `:(glob)x` from parsing as pathspec magic. `.` asks about `directory`.
  const input = [".", ...names.map((name) => `./${name}`)].map((entry) => `${entry}\0`).join("");
  // Exit status 1 means nothing is ignored: an answer, not a failure.
  const stdout = await git(directory, ["check-ignore", "--no-index", "-z", "--stdin"], input, [0, 1]);
  if (stdout === null) return null;
  let directoryIgnored = false;
  const matched: string[] = [];
  for (const record of stdout.split("\0")) {
    if (record === ".") directoryIgnored = true;
    else if (record.startsWith("./")) matched.push(record.slice(2));
  }
  if (matched.length === 0) return directoryIgnored ? null : new Set();
  const tracked = await readTrackedNames(directory, matched);
  if (tracked === null || (directoryIgnored && tracked.size === 0)) return null;
  return new Set(matched.filter((name) => !tracked.has(name)));
}

/** The test of why an entry of one listing of `directory` is hidden; null when it is shown. */
export async function fileTreeHiddenReasons(
  directory: string,
  names: readonly string[],
): Promise<(name: string) => FileTreeHiddenReason | null> {
  const candidates = names.filter((name) => !ALWAYS_HIDDEN_NAMES.has(name));
  const ignored = candidates.length > 0 ? await readGitIgnoredNames(directory, candidates) : null;
  return (name) => {
    if (ALWAYS_HIDDEN_NAMES.has(name)) return "always";
    if (!ignored) return isHiddenOutsideGit(name) ? "excluded" : null;
    return ignored.has(name) ? "ignored" : null;
  };
}
