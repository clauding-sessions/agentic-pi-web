// The changes view: a folder's git status with line counts, and one file's
// diff (from Pi Web's lib/git-changes.ts). Every git call goes through
// runGit() with filter drivers emptied, and diffs never run an external diff
// or textconv (S5). Unlike Pi Web, the cwd's own fsmonitor does not run either.
import { access, lstat, open, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { TEXT_PREVIEW_MAX_BYTES } from "@pi2web/shared/file-types";
import type { GitFileDiffResponse, GitFileStatus, GitStatusResponse } from "@pi2web/shared/git-types";
import { runGit } from "./run.ts";
import { classifyGitStatus, parseGitPorcelainV1, type GitPorcelainEntry } from "./status-parse.ts";

const STATUS_MAX_BUFFER = 8 * 1024 * 1024;
// A diff is bounded by its own output: a 1 MiB patch is past what the viewer can render.
const DIFF_MAX_BYTES = 1024 * 1024;
const STATUS_ENTRIES_PER_TURN = 1000;
// libuv's default thread pool: more reads only queue in front of the server's other fs work.
const UNTRACKED_READ_CONCURRENCY = 4;
const UNTRACKED_READ_CHUNK_BYTES = 64 * 1024;
const NEWLINE = 0x0a;
// Submodule work trees are other repositories with their own config: only their commit is compared.
const SUBMODULES = "--ignore-submodules=dirty";

/** `target` with its existing part's links resolved (macOS `/tmp` is a link; git names the real path). */
async function resolveExisting(target: string): Promise<string> {
  const absolute = resolve(target);
  for (let candidate = absolute; ; candidate = dirname(candidate)) {
    try {
      return join(await realpath(candidate), relative(candidate, absolute));
    } catch {
      if (dirname(candidate) === candidate) return absolute;
    }
  }
}

const isRelativeWithin = (rel: string) => rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
const isWithin = (parent: string, target: string) => isRelativeWithin(relative(resolve(parent), resolve(target)));
const toGitPath = (filePath: string) => filePath.split(sep).join("/");
const yieldToEventLoop = () => new Promise<void>((r) => setImmediate(r));

export async function findRepositoryRoot(cwd: string): Promise<string | null> {
  const result = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  return result.ok ? result.stdout.replace(/\r?\n$/, "") || null : null;
}

async function readStatusEntries(root: string, signal?: AbortSignal): Promise<GitPorcelainEntry[] | null> {
  const result = await runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", SUBMODULES], {
    neutralizeFilters: true,
    maxBuffer: STATUS_MAX_BUFFER,
    ...(signal ? { signal } : {}),
  });
  return result.ok ? parseGitPorcelainV1(result.stdout) : null;
}

async function readTrackedLineStats(root: string, cwd: string): Promise<{ additions: number; deletions: number }> {
  const pathspec = toGitPath(relative(root, cwd)) || ".";
  const result = await runGit(root, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", SUBMODULES, "--numstat", "HEAD", "--", pathspec], {
    neutralizeFilters: true,
    maxBuffer: STATUS_MAX_BUFFER,
  });
  let additions = 0;
  let deletions = 0;
  if (!result.ok) return { additions, deletions };
  for (const line of result.stdout.split(/\r?\n/)) {
    const [added, deleted] = line.split("\t", 2).map(Number);
    if (Number.isInteger(added)) additions += added as number;
    if (Number.isInteger(deleted)) deletions += deleted as number;
  }
  return { additions, deletions };
}

/** An untracked text file's lines as a new-file diff counts them; binary, empty, large or not a file: 0. */
async function countUntrackedTextLines(filePath: string, buffer: Buffer): Promise<number> {
  try {
    const stat = await lstat(filePath);
    if (!stat.isFile() || stat.size > TEXT_PREVIEW_MAX_BYTES || stat.size === 0) return 0;
    const handle = await open(filePath, "r");
    try {
      let total = 0;
      let newlines = 0;
      let lastByte = -1;
      while (total < stat.size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - total), null);
        if (bytesRead === 0) break;
        const chunk = buffer.subarray(0, bytesRead);
        if (chunk.includes(0)) return 0;
        for (let index = chunk.indexOf(NEWLINE); index !== -1; index = chunk.indexOf(NEWLINE, index + 1)) newlines++;
        lastByte = chunk[bytesRead - 1] as number;
        total += bytesRead;
      }
      if (total === 0) return 0;
      return lastByte === NEWLINE ? newlines : newlines + 1;
    } finally {
      await handle.close();
    }
  } catch {
    return 0;
  }
}

/** A few files at a time and async: tens of thousands read at once held the event loop for seconds. */
async function countUntrackedLines(filePaths: readonly string[], signal?: AbortSignal): Promise<number> {
  let next = 0;
  let total = 0;
  const worker = async () => {
    const buffer = Buffer.allocUnsafe(UNTRACKED_READ_CHUNK_BYTES);
    while (next < filePaths.length && !signal?.aborted) {
      // Read the count first: `total += await …` would add to the total as it was before the wait.
      const lines = await countUntrackedTextLines(filePaths[next++] as string, buffer);
      total += lines;
    }
  };
  await Promise.all(Array.from({ length: Math.min(UNTRACKED_READ_CONCURRENCY, filePaths.length) }, worker));
  return total;
}

const NOT_GIT: GitStatusResponse = { isGitRepository: false, repositoryRoot: null, files: [], additions: 0, deletions: 0 };

/** The changes under `cwd`, each named under the cwd as given. `signal` stops the scan (and throws). */
export async function getGitStatus(cwd: string, signal?: AbortSignal): Promise<GitStatusResponse> {
  const repositoryRoot = await findRepositoryRoot(cwd);
  if (!repositoryRoot) return NOT_GIT;
  const realRoot = await resolveExisting(repositoryRoot);
  const realCwd = await resolveExisting(cwd);
  const [entries, tracked] = await Promise.all([readStatusEntries(repositoryRoot, signal), readTrackedLineStats(realRoot, realCwd)]);
  signal?.throwIfAborted();
  if (!entries) return { ...NOT_GIT, isGitRepository: true, repositoryRoot };
  const files: GitFileStatus[] = [];
  for (const [index, entry] of entries.entries()) {
    if (index > 0 && index % STATUS_ENTRIES_PER_TURN === 0) {
      await yieldToEventLoop();
      signal?.throwIfAborted();
    }
    const rel = relative(realCwd, resolve(realRoot, entry.path));
    if (!isRelativeWithin(rel)) continue;
    files.push({ filePath: join(cwd, rel), ...classifyGitStatus(entry), indexStatus: entry.indexStatus, worktreeStatus: entry.worktreeStatus });
  }
  const untracked = await countUntrackedLines(files.flatMap((f) => (f.status === "untracked" ? [f.filePath] : [])), signal);
  signal?.throwIfAborted();
  return { isGitRepository: true, repositoryRoot, files, additions: tracked.additions + untracked, deletions: tracked.deletions };
}

function createAddedFilePatch(gitPath: string, content: string): string {
  if (content.length === 0) return "";
  const hasTrailingNewline = content.endsWith("\n");
  const lines = content.split("\n");
  if (hasTrailingNewline) lines.pop();
  const noNewline = !hasTrailingNewline && lines.length > 0 ? "\n\\ No newline at end of file" : "";
  return [`diff --git a/${gitPath} b/${gitPath}`, "new file mode 100644", "--- /dev/null", `+++ b/${gitPath}`, `@@ -0,0 +1,${lines.length} @@`, `${lines.map((l) => `+${l}`).join("\n")}${noNewline}`].join("\n");
}

async function trackedFilePatch(root: string, relativePath: string, originalPath?: string): Promise<string | null> {
  const paths = originalPath && originalPath !== relativePath ? [originalPath, relativePath] : [relativePath];
  const result = await runGit(root, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", SUBMODULES, "--unified=3", "HEAD", "--", ...paths], {
    neutralizeFilters: true,
    maxBuffer: DIFF_MAX_BYTES,
  });
  return result.ok ? result.stdout : null;
}

/** The file's own repository (a session may start in a folder holding several), else the cwd's. */
async function findFileRepositoryRoot(cwd: string, filePath: string): Promise<string | null> {
  let directory = dirname(resolve(filePath));
  while (!(await access(directory).then(() => true, () => false)) && dirname(directory) !== directory) directory = dirname(directory);
  return (await findRepositoryRoot(directory)) ?? (await findRepositoryRoot(cwd));
}

async function hasHeadBlob(root: string, gitPath: string): Promise<boolean> {
  const result = await runGit(root, ["cat-file", "-t", `HEAD:${gitPath}`]);
  return result.ok && result.stdout.trim() === "blob";
}

/** One file's diff against HEAD, or an added-file patch for a new one. The route checked the path. */
export async function getGitFileDiff(cwd: string, filePath: string): Promise<GitFileDiffResponse> {
  const repositoryRoot = await findFileRepositoryRoot(cwd, filePath);
  if (!repositoryRoot) return { supported: false };
  const realRoot = await resolveExisting(repositoryRoot);
  const realFilePath = await resolveExisting(filePath);
  // A file whose real path leaves the repository stays out.
  if (!isWithin(realRoot, realFilePath)) return { supported: false };
  const relativePath = toGitPath(relative(realRoot, realFilePath));
  const entry = (await readStatusEntries(repositoryRoot))?.find((candidate) => candidate.path === relativePath);
  if (!entry) return { supported: false };

  const { status } = classifyGitStatus(entry);
  if (status === "deleted") {
    const patch = await trackedFilePatch(repositoryRoot, relativePath, entry.originalPath);
    return patch?.includes("\n@@ ") ? { supported: true, status, patch } : { supported: false };
  }
  // The path as given, not its real path: a link would show its target's diff, a submodule is a folder.
  const stat = await lstat(resolve(filePath)).catch(() => null);
  if (!stat?.isFile()) return { supported: false };

  // A file in HEAD needs no working-copy bytes; a new one may, so only those are bounded.
  const hasHeadFile = status !== "untracked" && (await hasHeadBlob(repositoryRoot, entry.originalPath ?? relativePath));
  let newContent: string | undefined;
  if (!hasHeadFile) {
    if (stat.size > TEXT_PREVIEW_MAX_BYTES) return { supported: false };
    const buffer = await readFile(resolve(filePath));
    if (buffer.includes(0)) return { supported: false };
    newContent = buffer.toString("utf8");
  }
  let patch: string;
  if (status === "untracked") {
    patch = createAddedFilePatch(relativePath, newContent ?? "");
  } else {
    const tracked = await trackedFilePatch(repositoryRoot, relativePath, entry.originalPath);
    if (tracked === null) {
      if (status !== "added" || newContent === undefined) return { supported: false };
      patch = createAddedFilePatch(relativePath, newContent);
    } else {
      patch = tracked;
    }
  }
  return patch.includes("\n@@ ") ? { supported: true, status, patch } : { supported: false };
}
