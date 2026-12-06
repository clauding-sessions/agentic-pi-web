// Folders on the server's machine: the home folder, choosing a working folder
// (validate, the dated default, browse), Git worktrees, and the OS file manager.
import type { WorktreeChoice } from "../sessions/new-session-context";
import { jsonRequest, readAnswer, readJsonOrThrow, seg } from "./http";

let homeRequest: Promise<string | undefined> | null = null;

/** The server's home folder (asked once per page); undefined when it is unknown. */
export function readHome(): Promise<string | undefined> {
  homeRequest ??= fetch("/api/home")
    .then((r) => r.json() as Promise<{ home?: string }>)
    .then((d) => d.home || undefined)
    .catch(() => {
      homeRequest = null;
      return undefined;
    });
  return homeRequest;
}

/** What POST /api/cwd/validate answers for a folder the user picked. */
export interface ValidatedCwd {
  cwd?: string;
  projectRoot?: string;
  projectKey?: string;
}

export async function validateCwd(cwd: string, signal?: AbortSignal) {
  return readAnswer<ValidatedCwd>(await fetch("/api/cwd/validate", jsonRequest("POST", { cwd }, { signal })));
}

/** Creates (or finds) today's ~/pi-cwd/YYYYMMDD folder. */
export async function createDefaultCwd(): Promise<{ cwd?: string; error?: string }> {
  return (await fetch("/api/default-cwd", { method: "POST" })).json() as Promise<{ cwd?: string; error?: string }>;
}

/** GET /api/worktrees: the folder's project and its worktrees; a refusal comes as `error`. */
export interface WorktreeListing {
  projectRoot?: string;
  projectKey?: string;
  isGit?: boolean;
  isTopLevel?: boolean;
  currentWorktreePath?: string | null;
  worktrees?: WorktreeChoice[];
  error?: string;
}

export async function readWorktrees(cwd: string): Promise<WorktreeListing> {
  return (await fetch(`/api/worktrees?cwd=${seg(cwd)}`)).json() as Promise<WorktreeListing>;
}

/** A refusal names why (`code`), with the branch or the worktree in the way. */
export interface CreatedWorktree {
  path: string;
  branch?: string;
  worktreePath?: string;
}

export async function createWorktree(cwd: string, branch: string) {
  return readAnswer<CreatedWorktree>(await fetch("/api/worktrees", jsonRequest("POST", { cwd, branch })));
}

/** A checkout with changes is refused with `dirty` unless `force`. */
export async function removeWorktree(cwd: string, path: string, force: boolean) {
  return readAnswer<{ dirty: boolean }>(await fetch("/api/worktrees", jsonRequest("DELETE", { cwd, path, force })));
}

/** Whether the server can open this browser's OS file manager, and which one. */
export interface FileManagerAvailability {
  supported: boolean;
  reason: string | null;
  platform: string;
}

/** Null when the server does not say. */
export async function readFileManager(): Promise<FileManagerAvailability | null> {
  const res = await fetch("/api/open-in-explorer");
  return res.ok ? res.json() as Promise<FileManagerAvailability> : null;
}

/** Opens a folder (`cwd`) or shows an entry in its folder (`reveal`); resolves the refusal's code, or null. */
export async function openInFileManager(request: { cwd: string } | { reveal: string }): Promise<string | null> {
  const answer = await readAnswer<object>(await fetch("/api/open-in-explorer", jsonRequest("POST", request)));
  return answer.ok ? null : answer.data.error ?? `HTTP ${answer.status}`;
}

/** One folder (or drive) in the folder picker. */
export interface DirectoryChoice {
  name: string;
  path: string;
}

/** A folder's subfolders for the picker; with no folder, the server's starting point and its drives. */
export interface DirectoryListing {
  path?: string;
  parentPath?: string | null;
  directories?: DirectoryChoice[];
  drives?: DirectoryChoice[];
  error?: string;
}

export async function browseDirectories(directory?: string): Promise<DirectoryListing> {
  return readJsonOrThrow<DirectoryListing>(await fetch(`/api/cwd/browse${directory ? `?path=${encodeURIComponent(directory)}` : ""}`));
}

/** Creates `name` in `parentPath`; answers the new folder's path. */
export async function createChildDirectory(parentPath: string, name: string): Promise<string> {
  const response = await fetch("/api/cwd/browse", jsonRequest("POST", { path: parentPath, name }));
  const data = await readJsonOrThrow<{ path?: string }>(response);
  if (!data.path) throw new Error(`HTTP ${response.status}`);
  return data.path;
}
