// The changes view: a folder's changed files with `+N −M`, and one file's diff.
// Submodules are not entered (each has its own config, S5): a submodule whose
// checked-out commit differs from the recorded one is listed, read from its
// HEAD without a git process inside it; changes in its work tree are not.
import { existsSync, promises as fsPromises } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { TEXT_PREVIEW_MAX_BYTES, resolveExistingPath } from "@pi2web/files";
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

export interface GitFileDiffResponse {
  supported: boolean;
  status?: GitFileStatusKind;
  patch?: string;
}

export interface GitPorcelainEntry {
  path: string;
  originalPath?: string;
  indexStatus: string;
  worktreeStatus: string;
}

const SUBMODULES = "--ignore-submodules=dirty";
// A diff is bounded by its own output, never by the size of the file it describes.
const GIT_DIFF_MAX_BYTES = 1024 * 1024;
const STATUS_ENTRIES_PER_TURN = 1000;
// libuv's default thread pool: more reads only queue in front of the server's other fs work.
const UNTRACKED_READ_CONCURRENCY = 4;
const UNTRACKED_READ_CHUNK_BYTES = 64 * 1024;

export function parseGitPorcelainV1(output: string): GitPorcelainEntry[] {
  const records = output.split("\0");
  const entries: GitPorcelainEntry[] = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record || record.length < 4 || record[2] !== " ") continue;
    const indexStatus = record[0] ?? " ";
    const worktreeStatus = record[1] ?? " ";
    const entry: GitPorcelainEntry = { path: record.slice(3), indexStatus, worktreeStatus };
    if ("RC".includes(indexStatus) || "RC".includes(worktreeStatus)) {
      const original = records[++i];
      if (original) entry.originalPath = original;
    }
    entries.push(entry);
  }
  return entries;
}

const CONFLICT_STATUSES = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

export function classifyGitStatus(entry: GitPorcelainEntry): Pick<GitFileStatus, "status" | "code"> {
  const pair = `${entry.indexStatus}${entry.worktreeStatus}`;
  if (pair === "??") return { status: "untracked", code: "U" };
  if (CONFLICT_STATUSES.has(pair) || pair.includes("U")) return { status: "conflict", code: "C" };
  if (pair.includes("D")) return { status: "deleted", code: "D" };
  if (pair.includes("R") || pair.includes("C")) return { status: "renamed", code: "R" };
  if (pair.includes("A")) return { status: "added", code: "A" };
  return { status: "modified", code: "M" };
}

/** Whether a `relative()` answer stays inside the folder it was taken from. */
function isRelativeWithin(rel: string): boolean {
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

export async function repositoryRoot(cwd: string): Promise<string | null> {
  try {
    return (await runGit(cwd, ["rev-parse", "--show-toplevel"])).replace(/\n$/, "") || null;
  } catch {
    return null;
  }
}

async function statusEntries(root: string): Promise<GitPorcelainEntry[]> {
  return parseGitPorcelainV1(await runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", SUBMODULES], { filters: true }));
}

async function trackedLineStats(root: string, cwd: string): Promise<{ additions: number; deletions: number }> {
  const pathspec = relative(root, cwd) || ".";
  try {
    const out = await runGit(root, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", SUBMODULES, "--numstat", "HEAD", "--", pathspec], { filters: true });
    let additions = 0;
    let deletions = 0;
    for (const line of out.split("\n")) {
      const [added, deleted] = line.split("\t", 2).map(Number);
      if (Number.isInteger(added)) additions += added as number;
      if (Number.isInteger(deleted)) deletions += deleted as number;
    }
    return { additions, deletions };
  } catch {
    return { additions: 0, deletions: 0 };
  }
}

/**
 * An untracked text file's lines as a new-file diff counts them. Empty,
 * binary (a NUL), larger than the text preview, or not a regular file: 0.
 */
async function untrackedTextLines(filePath: string, buffer: Buffer): Promise<number> {
  try {
    const info = await fsPromises.lstat(filePath);
    if (!info.isFile() || info.size > TEXT_PREVIEW_MAX_BYTES || info.size === 0) return 0;
    const handle = await fsPromises.open(filePath, "r");
    try {
      let total = 0;
      let newlines = 0;
      let lastByte = -1;
      while (total < info.size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, info.size - total), null);
        if (bytesRead === 0) break;
        const chunk = buffer.subarray(0, bytesRead);
        if (chunk.includes(0)) return 0;
        for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, i + 1)) newlines++;
        lastByte = chunk[bytesRead - 1] ?? -1;
        total += bytesRead;
      }
      if (total === 0) return 0;
      return lastByte === 10 ? newlines : newlines + 1;
    } finally {
      await handle.close();
    }
  } catch {
    return 0;
  }
}

// A few files at a time: tens of thousands read in one go held the event loop (Pi Web #1584).
async function untrackedLines(paths: readonly string[], signal?: AbortSignal): Promise<number> {
  let next = 0;
  let total = 0;
  const worker = async () => {
    const buffer = Buffer.allocUnsafe(UNTRACKED_READ_CHUNK_BYTES);
    while (next < paths.length && !signal?.aborted) {
      // Awaited first: `total += await …` would add to the total read before the wait.
      const lines = await untrackedTextLines(paths[next++] as string, buffer);
      total += lines;
    }
  };
  await Promise.all(Array.from({ length: Math.min(UNTRACKED_READ_CONCURRENCY, paths.length) }, worker));
  return total;
}

/** A folder's changed files. Every call scans afresh; `signal` (the request's) stops it. */
export async function getGitStatus(cwd: string, signal?: AbortSignal): Promise<GitStatusResponse> {
  const root = await repositoryRoot(cwd);
  if (!root) return { isGitRepository: false, repositoryRoot: null, files: [], additions: 0, deletions: 0 };
  // git names the repository by its real path; the cwd may reach it through a link.
  const realRoot = resolveExistingPath(root);
  const realCwd = resolveExistingPath(cwd);
  const [entries, tracked] = await Promise.all([statusEntries(root), trackedLineStats(realRoot, realCwd)]);
  const files: GitFileStatus[] = [];
  for (const [index, entry] of entries.entries()) {
    if (index > 0 && index % STATUS_ENTRIES_PER_TURN === 0) {
      await new Promise((r) => setImmediate(r));
      signal?.throwIfAborted();
    }
    const rel = relative(realCwd, resolve(realRoot, entry.path));
    if (!isRelativeWithin(rel)) continue;
    files.push({ filePath: join(cwd, rel), ...classifyGitStatus(entry), indexStatus: entry.indexStatus, worktreeStatus: entry.worktreeStatus });
  }
  const added = await untrackedLines(files.flatMap((f) => (f.status === "untracked" ? [f.filePath] : [])), signal);
  signal?.throwIfAborted();
  return { isGitRepository: true, repositoryRoot: root, files, additions: tracked.additions + added, deletions: tracked.deletions };
}

function addedFilePatch(gitPath: string, content: string): string {
  if (content.length === 0) return "";
  const trailing = content.endsWith("\n");
  const lines = content.split("\n");
  if (trailing) lines.pop();
  const marker = !trailing && lines.length > 0 ? "\n\\ No newline at end of file" : "";
  return [`diff --git a/${gitPath} b/${gitPath}`, "new file mode 100644", "--- /dev/null", `+++ b/${gitPath}`, `@@ -0,0 +1,${lines.length} @@`, `${lines.map((l) => `+${l}`).join("\n")}${marker}`].join("\n");
}

async function trackedFilePatch(root: string, relativePath: string, originalPath?: string): Promise<string | null> {
  const paths = originalPath && originalPath !== relativePath ? [originalPath, relativePath] : [relativePath];
  try {
    return await runGit(root, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", SUBMODULES, "--unified=3", "HEAD", "--", ...paths], { filters: true, maxBuffer: GIT_DIFF_MAX_BYTES });
  } catch {
    return null;
  }
}

async function hasHeadBlob(root: string, gitPath: string): Promise<boolean> {
  try {
    return (await runGit(root, ["cat-file", "-t", `HEAD:${gitPath}`])).trim() === "blob";
  } catch {
    return false;
  }
}

/** The file's own repository (a session may start in a folder holding several), from its nearest existing folder. */
async function fileRepositoryRoot(cwd: string, filePath: string): Promise<string | null> {
  let directory = dirname(resolve(filePath));
  while (!existsSync(directory) && dirname(directory) !== directory) directory = dirname(directory);
  return (await repositoryRoot(directory)) ?? (await repositoryRoot(cwd));
}

export async function getGitFileDiff(cwd: string, filePath: string): Promise<GitFileDiffResponse> {
  const root = await fileRepositoryRoot(cwd, filePath);
  if (!root) return { supported: false };
  const realRoot = resolveExistingPath(root);
  const realFile = resolveExistingPath(filePath);
  const relativePath = relative(realRoot, realFile);
  if (!isRelativeWithin(relativePath) || relativePath === "") return { supported: false };
  const entry = (await statusEntries(root)).find((candidate) => candidate.path === relativePath);
  if (!entry) return { supported: false };

  const { status } = classifyGitStatus(entry);
  if (status === "deleted") {
    const patch = await trackedFilePatch(root, relativePath, entry.originalPath);
    return patch?.includes("\n@@ ") ? { supported: true, status, patch } : { supported: false };
  }
  // The path as given: a link would show its target's diff, and a submodule is a folder.
  const info = await fsPromises.lstat(resolve(filePath)).catch(() => null);
  if (!info?.isFile()) return { supported: false };

  // A path in HEAD needs no working-copy bytes; a new file's bytes are bounded.
  const inHead = status !== "untracked" && (await hasHeadBlob(root, entry.originalPath ?? relativePath));
  let newContent: string | undefined;
  if (!inHead) {
    if (info.size > TEXT_PREVIEW_MAX_BYTES) return { supported: false };
    const buffer = await fsPromises.readFile(resolve(filePath));
    if (buffer.includes(0)) return { supported: false };
    newContent = buffer.toString("utf8");
  }
  let patch: string;
  if (status === "untracked") {
    patch = addedFilePatch(relativePath, newContent ?? "");
  } else {
    const tracked = await trackedFilePatch(root, relativePath, entry.originalPath);
    if (tracked === null) {
      if (status !== "added" || newContent === undefined) return { supported: false };
      patch = addedFilePatch(relativePath, newContent);
    } else {
      patch = tracked;
    }
  }
  return patch.includes("\n@@ ") ? { supported: true, status, patch } : { supported: false };
}
