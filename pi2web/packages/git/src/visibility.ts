// Which folder entries the file tree lists.
//
// Inside a Git work tree the repository decides: an entry is hidden only when
// Git ignores it, so a tracked `build/` or `dist/` stays browsable. Where Git
// has no view of a folder, a fixed list of generated names stands in for a
// .gitignore. `.git` and `.DS_Store` are hidden either way.
//
// Visibility only: hidden entries stay readable through the file routes,
// which authorize by allowed folder and never ask this module.
import { runGit } from "./run.ts";

/** `ignored`: Git ignores it. `excluded`: the name list, outside Git. `always`: `.git`, `.DS_Store`. */
export type FileTreeHiddenReason = "ignored" | "excluded" | "always";

const HIDDEN_NAMES = new Set([
  "node_modules", ".git", ".next", "dist", "build", "__pycache__",
  ".turbo", ".cache", "coverage", ".pytest_cache", ".mypy_cache",
  "target", "vendor", ".DS_Store",
]);
const HIDDEN_SUFFIXES = [".pyc"];
const ALWAYS_HIDDEN_NAMES = new Set([".git", ".DS_Store"]);
// The listing waits on git; a slow one degrades to the name list.
const GIT_TIMEOUT_MS = 5_000;
// Keeps each ls-files command line well inside ARG_MAX.
const MAX_PATHSPEC_CHARS = 16_000;

/** The name rule for folders no Git work tree covers. */
export function isHiddenOutsideGit(name: string): boolean {
  return HIDDEN_NAMES.has(name) || HIDDEN_SUFFIXES.some((suffix) => name.endsWith(suffix));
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
async function readTrackedNames(directory: string, names: readonly string[], env: NodeJS.ProcessEnv): Promise<Set<string> | null> {
  const tracked = new Set<string>();
  for (const batch of pathspecBatches(names)) {
    // `--literal-pathspecs` keeps `*`, `[id]` and a leading `:(` literal.
    const stdout = await runGit(directory, ["--literal-pathspecs", "ls-files", "-z", "--cached", "--", ...batch], { env, timeoutMs: GIT_TIMEOUT_MS });
    if (stdout === null) return null;
    for (const record of stdout.split("\0")) {
      if (record) tracked.add(record.split("/", 1)[0] ?? record);
    }
  }
  return tracked;
}

/**
 * Which of `names` (entries of `directory`) Git ignores. `check-ignore
 * --no-index` matches all names in one process without reading the index
 * (asking with the index scans it once per name). Ignoring never applies to
 * what Git tracks, so a match with a tracked path at or below it is shown.
 *
 * Null when Git has no view of `directory`: outside a work tree, git missing
 * or failing, or `directory` itself ignored with nothing tracked below it (a
 * scratch folder under a repository that ignores `*` would list as empty).
 */
export async function readGitIgnoredNames(directory: string, names: readonly string[], env: NodeJS.ProcessEnv): Promise<Set<string> | null> {
  // `./` keeps a name such as `:(glob)x` from parsing as pathspec magic.
  const input = [".", ...names.map((name) => `./${name}`)].map((entry) => `${entry}\0`).join("");
  const stdout = await runGit(directory, ["check-ignore", "--no-index", "-z", "--stdin"], { env, input, okExitCodes: [0, 1], timeoutMs: GIT_TIMEOUT_MS });
  if (stdout === null) return null;
  let directoryIgnored = false;
  const matched: string[] = [];
  for (const record of stdout.split("\0")) {
    if (record === ".") directoryIgnored = true;
    else if (record.startsWith("./")) matched.push(record.slice(2));
  }
  if (matched.length === 0) return directoryIgnored ? null : new Set();
  const tracked = await readTrackedNames(directory, matched, env);
  if (tracked === null || (directoryIgnored && tracked.size === 0)) return null;
  return new Set(matched.filter((name) => !tracked.has(name)));
}

/** Why an entry of one listing of `directory` is hidden; null when it is shown. */
export async function fileTreeHiddenReasons(
  directory: string,
  names: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<(name: string) => FileTreeHiddenReason | null> {
  const candidates = names.filter((name) => !ALWAYS_HIDDEN_NAMES.has(name));
  const ignored = candidates.length > 0 ? await readGitIgnoredNames(directory, candidates, env) : null;
  return (name) => {
    if (ALWAYS_HIDDEN_NAMES.has(name)) return "always";
    if (!ignored) return isHiddenOutsideGit(name) ? "excluded" : null;
    return ignored.has(name) ? "ignored" : null;
  };
}
