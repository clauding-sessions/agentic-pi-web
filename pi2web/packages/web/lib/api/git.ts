// Git of a folder: changed files and one file's diff.
import type { GitFileDiffResponse } from "../git-types";

/** One file's diff; null when the folder has none to show (not a repository, refused, binary). */
export async function readGitDiff(cwd: string, path: string): Promise<GitFileDiffResponse | null> {
  const response = await fetch(`/api/git/diff?${new URLSearchParams({ cwd, path }).toString()}`);
  const next = await response.json() as GitFileDiffResponse & { error?: string };
  return response.ok && next.supported && typeof next.patch === "string" ? next : null;
}
