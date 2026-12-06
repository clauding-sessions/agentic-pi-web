// Git of a folder: changed files and one file's diff.
import type { GitFileDiffResponse, GitStatusResponse } from "../files/git-types";
import { readOkJson } from "./http";

/** The folder's changed files. */
export async function readGitStatus(cwd: string, signal: AbortSignal): Promise<GitStatusResponse> {
  const response = await fetch(`/api/git/status?${new URLSearchParams({ cwd }).toString()}`, { signal });
  return readOkJson<GitStatusResponse>(response, "Failed to load Git status");
}

/** One file's diff; null when the folder has none to show (not a repository, refused, binary). */
export async function readGitDiff(cwd: string, path: string): Promise<GitFileDiffResponse | null> {
  const response = await fetch(`/api/git/diff?${new URLSearchParams({ cwd, path }).toString()}`);
  const next = await response.json() as GitFileDiffResponse & { error?: string };
  return response.ok && next.supported && typeof next.patch === "string" ? next : null;
}
