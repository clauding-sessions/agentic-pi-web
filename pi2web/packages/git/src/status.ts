// The changes view: which files of a folder's repository changed, and the
// header's +N/−N. Ported from Pi Web's lib/git-changes.ts and git-status.ts.
// Every git call goes through `runGit()` (S5): unlike Pi Web, the cwd's own
// repository gets no fsmonitor either.
import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { runGit } from "./run.ts";

export type GitFileStatusKind = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";

export interface GitFileStatus {
  filePath: string;
  status: GitFileStatusKind;
  code: "M" | "A" | "D" | "R" | "U" | "C";
  indexStatus: string;
  worktreeStatus: string;
}

export interface GitStatusResponse {
  isGitRepository: boolean;
  repositoryRoot: string | null;
  files: GitFileStatus[];
  additions: number;
  deletions: number;
}

export interface PorcelainEntry {
  path: string;
  originalPath?: string;
  indexStatus: string;
  worktreeStatus: string;
}

/** A diff is bounded by its own output, never by the size of the file it describes. */
export const STATUS_MAX_BYTES = 8 * 1024 * 1024;
/** An untracked file counts its lines up to the text preview's size (256 KiB). */
export const UNTRACKED_COUNT_MAX_BYTES = 256 * 1024;

export function parsePorcelainV1(output: string): PorcelainEntry[] {
  const records = output.split("\0");
  const entries: PorcelainEntry[] = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record || record.length < 4 || record[2] !== " ") continue;
    const indexStatus = record[0] ?? " ";
    const worktreeStatus = record[1] ?? " ";
    const entry: PorcelainEntry = { path: record.slice(3), indexStatus, worktreeStatus };
    if ([indexStatus, worktreeStatus].some((s) => s === "R" || s === "C")) entry.originalPath = records[++i] || undefined;
    entries.push(entry);
  }
  return entries;
}

const CONFLICTS = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

export function classifyStatus(entry: PorcelainEntry): Pick<GitFileStatus, "status" | "code"> {
  const pair = `${entry.indexStatus}${entry.worktreeStatus}`;
  if (pair === "??") return { status: "untracked", code: "U" };
  if (CONFLICTS.has(pair) || pair.includes("U")) return { status: "conflict", code: "C" };
  if (pair.includes("D")) return { status: "deleted", code: "D" };
  if (pair.includes("R") || pair.includes("C")) return { status: "renamed", code: "R" };
  if (pair.includes("A")) return { status: "added", code: "A" };
  return { status: "modified", code: "M" };
}

export function isRelativeWithin(rel: string): boolean {
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !rel.startsWith("/"));
}

/** The real path of `path`, or of its nearest existing ancestor joined with the rest. */
export async function realOrNearest(path: string): Promise<string> {
  const rest: string[] = [];
  for (let dir = resolve(path); ; dir = dirname(dir)) {
    const real = await realpath(dir).catch(() => undefined);
    if (real !== undefined) return join(real, ...rest.reverse());
    if (dirname(dir) === dir) return resolve(path);
    rest.push(basename(dir));
  }
}

export async function repositoryRoot(cwd: string, signal?: AbortSignal): Promise<string | null> {
  const result = await runGit(cwd, ["rev-parse", "--show-toplevel"], { readOnly: true, ...(signal ? { signal } : {}) });
  return result.code === 0 ? result.stdout.replace(/\n$/, "") || null : null;
}

export async function statusEntries(root: string, signal?: AbortSignal): Promise<PorcelainEntry[] | null> {
  const result = await runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], {
    readOnly: true,
    maxBytes: STATUS_MAX_BYTES,
    ...(signal ? { signal } : {}),
  });
  return result.code === 0 ? parsePorcelainV1(result.stdout) : null;
}

async function trackedLineStats(root: string, cwd: string, signal?: AbortSignal): Promise<{ additions: number; deletions: number }> {
  const pathspec = relative(root, cwd).split(sep).join("/") || ".";
  const result = await runGit(root, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--numstat", "HEAD", "--", pathspec], {
    readOnly: true,
    ...(signal ? { signal } : {}),
  });
  let additions = 0;
  let deletions = 0;
  if (result.code !== 0) return { additions, deletions };
  for (const line of result.stdout.split("\n")) {
    const [added, deleted] = line.split("\t", 2).map(Number);
    if (Number.isInteger(added)) additions += added ?? 0;
    if (Number.isInteger(deleted)) deletions += deleted ?? 0;
  }
  return { additions, deletions };
}

/** An untracked text file's lines as a new-file diff counts them; binary, empty, large or not a file: 0. */
async function countLines(path: string, buffer: Buffer): Promise<number> {
  try {
    const s = await lstat(path);
    if (!s.isFile() || s.size === 0 || s.size > UNTRACKED_COUNT_MAX_BYTES) return 0;
    const handle = await open(path, "r");
    try {
      let total = 0;
      let newlines = 0;
      let last = -1;
      while (total < s.size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, s.size - total), null);
        if (bytesRead === 0) break;
        const chunk = buffer.subarray(0, bytesRead);
        if (chunk.includes(0)) return 0;
        for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, i + 1)) newlines++;
        last = chunk[bytesRead - 1] ?? -1;
        total += bytesRead;
      }
      return total === 0 ? 0 : last === 10 ? newlines : newlines + 1;
    } finally {
      await handle.close();
    }
  } catch {
    return 0;
  }
}

/** Four reads at a time (libuv's pool), async: tens of thousands of files must not hold the event loop. */
async function countUntrackedLines(paths: readonly string[], signal?: AbortSignal): Promise<number> {
  let next = 0;
  let total = 0;
  const worker = async () => {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    while (next < paths.length && !signal?.aborted) total += await countLines(paths[next++] ?? "", buffer);
  };
  await Promise.all(Array.from({ length: Math.min(4, paths.length) }, worker));
  return total;
}

/**
 * The changed files under `cwd` (reported under `cwd` as given, the way the
 * tree lists them) and the line counts. `signal`: the request's; a request
 * the explorer replaced stops its scan.
 */
export async function gitStatus(cwd: string, signal?: AbortSignal): Promise<GitStatusResponse> {
  signal?.throwIfAborted();
  const root = await repositoryRoot(cwd, signal);
  signal?.throwIfAborted();
  const none = { isGitRepository: false, repositoryRoot: null, files: [], additions: 0, deletions: 0 };
  if (!root) return none;
  // git names the repository by its real path; the cwd may reach it through a link.
  const realRoot = await realOrNearest(root);
  const realCwd = await realOrNearest(cwd);
  const [entries, tracked] = await Promise.all([statusEntries(root, signal), trackedLineStats(realRoot, realCwd, signal)]);
  const files: GitFileStatus[] = [];
  for (const [index, entry] of (entries ?? []).entries()) {
    if (index > 0 && index % 1000 === 0) {
      await new Promise((r) => setImmediate(r));
      signal?.throwIfAborted();
    }
    const rel = relative(realCwd, resolve(realRoot, entry.path));
    if (!isRelativeWithin(rel)) continue;
    files.push({ filePath: join(cwd, rel), ...classifyStatus(entry), indexStatus: entry.indexStatus, worktreeStatus: entry.worktreeStatus });
  }
  const untracked = await countUntrackedLines(files.filter((f) => f.status === "untracked").map((f) => f.filePath), signal);
  signal?.throwIfAborted();
  return { isGitRepository: true, repositoryRoot: root, files, additions: tracked.additions + untracked, deletions: tracked.deletions };
}
