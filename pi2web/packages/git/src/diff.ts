// One changed file's diff for the viewer. Ported from Pi Web's
// lib/git-changes.ts. The file's own repository answers (a session may work
// in a plain folder holding several), through `runGit()`, with
// `--no-ext-diff --no-textconv`: no diff driver of the repository runs (S5).
import { existsSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { runGit } from "./run.ts";
import { UNTRACKED_COUNT_MAX_BYTES, classifyStatus, isRelativeWithin, realOrNearest, repositoryRoot, statusEntries, type GitFileStatusKind } from "./status.ts";

export interface GitFileDiffResponse {
  supported: boolean;
  status?: GitFileStatusKind;
  patch?: string;
}

/** A 1 MiB patch is already far past what the viewer can usefully show. */
const DIFF_MAX_BYTES = 1024 * 1024;

function addedFilePatch(gitPath: string, content: string): string {
  if (content.length === 0) return "";
  const trailingNewline = content.endsWith("\n");
  const lines = content.split("\n");
  if (trailingNewline) lines.pop();
  const marker = !trailingNewline && lines.length > 0 ? "\n\\ No newline at end of file" : "";
  return [
    `diff --git a/${gitPath} b/${gitPath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${gitPath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    `${lines.map((line) => `+${line}`).join("\n")}${marker}`,
  ].join("\n");
}

async function trackedPatch(root: string, path: string, originalPath?: string): Promise<string | null> {
  const paths = originalPath && originalPath !== path ? [originalPath, path] : [path];
  // `--literal-pathspecs`: a name such as `[id].tsx` is the file, not a pattern.
  const result = await runGit(root, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--unified=3", "HEAD", "--", ...paths], {
    readOnly: true,
    maxBytes: DIFF_MAX_BYTES,
  });
  return result.code === 0 ? result.stdout : null;
}

async function hasHeadBlob(root: string, path: string): Promise<boolean> {
  const result = await runGit(root, ["cat-file", "-t", `HEAD:${path}`], { readOnly: true });
  return result.code === 0 && result.stdout.trim() === "blob";
}

/** The file's repository, from its nearest existing folder (a deleted file's may be gone too), else the cwd's. */
async function fileRepositoryRoot(cwd: string, filePath: string): Promise<string | null> {
  let directory = dirname(resolve(filePath));
  while (!existsSync(directory) && dirname(directory) !== directory) directory = dirname(directory);
  return (await repositoryRoot(directory)) ?? (await repositoryRoot(cwd));
}

export async function gitFileDiff(cwd: string, filePath: string): Promise<GitFileDiffResponse> {
  const root = await fileRepositoryRoot(cwd, filePath);
  if (!root) return { supported: false };
  const realRoot = await realOrNearest(root);
  const realFile = await realOrNearest(filePath);
  const rel = relative(realRoot, realFile);
  // A file whose real path leaves the repository stays out.
  if (!isRelativeWithin(rel)) return { supported: false };
  const gitPath = rel.split(sep).join("/");
  const entry = (await statusEntries(root))?.find((candidate) => candidate.path === gitPath);
  if (!entry) return { supported: false };

  const { status } = classifyStatus(entry);
  if (status === "deleted") {
    const patch = await trackedPatch(root, gitPath, entry.originalPath);
    return patch?.includes("\n@@ ") ? { supported: true, status, patch } : { supported: false };
  }
  // The path as given, not its real path: a file turned into a link would show its target.
  const s = await lstat(resolve(filePath)).catch(() => null);
  if (!s?.isFile()) return { supported: false };

  // A path in HEAD needs no working copy: git reads the blobs and caps its output.
  // A new file may need its bytes for an added-file patch, so only those are bounded.
  const inHead = status !== "untracked" && (await hasHeadBlob(root, entry.originalPath ?? gitPath));
  let content: string | undefined;
  if (!inHead) {
    if (s.size > UNTRACKED_COUNT_MAX_BYTES) return { supported: false };
    const bytes = await readFile(resolve(filePath));
    if (bytes.includes(0)) return { supported: false };
    content = bytes.toString("utf8");
  }
  let patch: string;
  if (status === "untracked") {
    patch = addedFilePatch(gitPath, content ?? "");
  } else {
    const tracked = await trackedPatch(root, gitPath, entry.originalPath);
    if (tracked === null) {
      if (status !== "added" || content === undefined) return { supported: false };
      patch = addedFilePatch(gitPath, content);
    } else {
      patch = tracked;
    }
  }
  return patch.includes("\n@@ ") ? { supported: true, status, patch } : { supported: false };
}
