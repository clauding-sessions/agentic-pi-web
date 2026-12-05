// A folder's file list for @-mentions and the explorer's search
// (GET /api/file-index). The server caches the list per folder for a few seconds.
import type { FileIndexEntry } from "@pi2web/shared/file-fuzzy";
import { readOkJson } from "./http";

/** Every file of the folder, up to the server's cap; `truncated` when it cut the list. */
export async function readFileIndex(cwd: string): Promise<{ files: string[]; truncated: boolean }> {
  const data = await readOkJson<{ files?: string[]; truncated?: boolean }>(
    await fetch(`/api/file-index?${new URLSearchParams({ cwd }).toString()}`),
    "File index failed",
  );
  return { files: data.files ?? [], truncated: !!data.truncated };
}

/** The server's ranking of the whole folder against `query`. */
export async function searchFileIndex(cwd: string, query: string, signal?: AbortSignal): Promise<FileIndexEntry[]> {
  const data = await readOkJson<{ matches?: FileIndexEntry[] }>(
    await fetch(`/api/file-index?${new URLSearchParams({ cwd, q: query }).toString()}`, { signal }),
    "File search failed",
  );
  return data.matches ?? [];
}
