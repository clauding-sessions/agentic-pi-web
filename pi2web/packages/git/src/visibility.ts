// Which entries the file tree hides, Git's view: inside a work tree an entry
// is hidden only when Git ignores it, so a tracked `build/` stays listed (Pi
// Web #677). Where Git has no view (outside a work tree, git failing or
// slow, an ignored folder with nothing tracked below) the files package's
// name list stands in. Visibility only, never access.
import { ALWAYS_HIDDEN_NAMES, isHiddenOutsideGit, type FileListing, type HiddenReasons } from "@pi2web/files";
import { runGit } from "./run.ts";

// The listing waits on git, so a slow one falls back to the name list.
const GIT_TIMEOUT_MS = 5_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;
// Well inside the argument limits when names go to ls-files.
const MAX_PATHSPEC_CHARS = 16_000;

async function gitOrNull(directory: string, args: readonly string[], input?: string, okExitCodes: readonly number[] = [0]): Promise<string | null> {
  try {
    return await runGit(directory, args, { timeoutMs: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, okExitCodes, ...(input === undefined ? {} : { input }) });
  } catch {
    return null;
  }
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
async function trackedNames(directory: string, names: readonly string[]): Promise<Set<string> | null> {
  const tracked = new Set<string>();
  for (const batch of pathspecBatches(names)) {
    // `--literal-pathspecs`: `*`, `[id]` and a leading `:(` stay literal.
    const out = await gitOrNull(directory, ["--literal-pathspecs", "ls-files", "-z", "--cached", "--", ...batch]);
    if (out === null) return null;
    for (const record of out.split("\0")) if (record) tracked.add(record.split("/", 1)[0] ?? record);
  }
  return tracked;
}

/**
 * The names Git ignores in `directory`: one `check-ignore --no-index` for all
 * of them (with the index it scans the whole index once per name), then the
 * matched names that hold a tracked path are shown after all. Null where Git
 * has no view of the folder.
 */
export async function readGitIgnoredNames(directory: string, names: readonly string[]): Promise<Set<string> | null> {
  // `./name`: a name such as `:(glob)x` must not parse as pathspec magic. `.` asks about the folder.
  const input = [".", ...names.map((name) => `./${name}`)].map((entry) => `${entry}\0`).join("");
  // Exit 1: nothing ignored, an answer.
  const out = await gitOrNull(directory, ["check-ignore", "--no-index", "-z", "--stdin"], input, [0, 1]);
  if (out === null) return null;
  let directoryIgnored = false;
  const matched: string[] = [];
  for (const record of out.split("\0")) {
    if (record === ".") directoryIgnored = true;
    else if (record.startsWith("./")) matched.push(record.slice(2));
  }
  if (matched.length === 0) return directoryIgnored ? null : new Set();
  const tracked = await trackedNames(directory, matched);
  if (tracked === null || (directoryIgnored && tracked.size === 0)) return null;
  return new Set(matched.filter((name) => !tracked.has(name)));
}

/** The tree's hidden entries with Git's view, for `listDirectory`. */
export const gitHiddenReasons: HiddenReasons = async (directory, names) => {
  const candidates = names.filter((name) => !ALWAYS_HIDDEN_NAMES.has(name));
  const ignored = candidates.length > 0 ? await readGitIgnoredNames(directory, candidates) : null;
  return (name) => {
    if (ALWAYS_HIDDEN_NAMES.has(name)) return "always";
    if (!ignored) return isHiddenOutsideGit(name) ? "excluded" : null;
    return ignored.has(name) ? "ignored" : null;
  };
};

const LS_FILES_HARD_CAP = 200_000;

/** The `@` index inside a work tree: tracked and untracked files git does not ignore. Null outside one. */
export async function gitListFiles(cwd: string): Promise<FileListing | null> {
  let out: string;
  try {
    out = await runGit(cwd, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { timeoutMs: 10_000, maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
  // `--cached` lists a path once per index stage: a file in a merge conflict would show three times.
  const files = [...new Set(out.split("\0").filter(Boolean))];
  return files.length > LS_FILES_HARD_CAP ? { files: files.slice(0, LS_FILES_HARD_CAP), hardTruncated: true } : { files, hardTruncated: false };
}
