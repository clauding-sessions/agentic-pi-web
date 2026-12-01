// What the file tree leaves out inside a Git work tree: the repository
// decides. An entry is hidden only when Git ignores it, so a tracked `build/`
// stays; where Git has no view (outside a work tree, git failing or slow, an
// ignored folder with nothing tracked below), the name list stands in.
// Ported from Pi Web's lib/file-tree-visibility.ts; git through `runGit()`.
import { runGit } from "@pi2web/git";
import { nameListReason, type HiddenReason, type HiddenReasons } from "./listing.ts";

// The listing waits on git: a slow one degrades to the name list.
const GIT_TIMEOUT_MS = 5_000;
const MAX_PATHSPEC_CHARS = 16_000;

async function git(directory: string, args: string[], input: string, okCodes: readonly number[] = [0]): Promise<string | null> {
  const result = await runGit(directory, args, { input, timeoutMs: GIT_TIMEOUT_MS, readOnly: true });
  return result.code !== null && okCodes.includes(result.code) ? result.stdout : null;
}

function batches(names: readonly string[]): string[][] {
  const out: string[][] = [];
  let batch: string[] = [];
  let size = 0;
  for (const name of names) {
    if (batch.length > 0 && size + name.length + 1 > MAX_PATHSPEC_CHARS) {
      out.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(name);
    size += name.length + 1;
  }
  if (batch.length > 0) out.push(batch);
  return out;
}

/** Which of `names` hold something Git tracks (the name or a path below it); null when git fails. */
async function trackedNames(directory: string, names: readonly string[]): Promise<Set<string> | null> {
  const tracked = new Set<string>();
  for (const batch of batches(names)) {
    // `--literal-pathspecs` keeps `*`, `[id]` and a leading `:(` literal.
    const out = await git(directory, ["--literal-pathspecs", "ls-files", "-z", "--cached", "--", ...batch], "");
    if (out === null) return null;
    for (const record of out.split("\0")) if (record) tracked.add(record.split("/", 1)[0] ?? record);
  }
  return tracked;
}

/**
 * The names Git ignores, or null when Git has no view of `directory`.
 * `check-ignore --no-index` matches all names in one process without reading
 * the index (with it, one whole-index scan per name); a matched name that
 * holds a tracked path is shown after all, since ignoring never applies to
 * what Git tracks.
 */
export async function gitIgnoredNames(directory: string, names: readonly string[]): Promise<Set<string> | null> {
  // `./` keeps a name such as `:(glob)x` from parsing as pathspec magic; `.` asks about the folder.
  const input = [".", ...names.map((n) => `./${n}`)].map((e) => `${e}\0`).join("");
  // Exit 1: nothing ignored, an answer.
  const out = await git(directory, ["check-ignore", "--no-index", "-z", "--stdin"], input, [0, 1]);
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

export const gitHiddenReasons: HiddenReasons = async (directory, names) => {
  const candidates = names.filter((name) => nameListReason(name) !== "always");
  const ignored = candidates.length > 0 ? await gitIgnoredNames(directory, candidates) : null;
  return (name): HiddenReason | null => {
    const byName = nameListReason(name);
    if (byName === "always" || !ignored) return byName;
    return ignored.has(name) ? "ignored" : null;
  };
};
