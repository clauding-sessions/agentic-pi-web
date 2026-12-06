// The file explorer's model: the tree's nodes, the open-folder sets, what Git reports changed and
// how an upload or a move is reported. Nothing here touches React; the explorer's hooks keep the
// state and components/file-explorer/ draws it.
import type { DirectoryEntry, UploadResponse } from "@/lib/api/files";
import { getFileDirectory, getRelativeFilePath, joinFilePath, normalizeFilePathSlashes } from "@/lib/files/file-paths";
import { summarizeNames, uploadTopEntries } from "@/lib/files/file-upload";
import type { FileTreeHiddenReason } from "@/lib/files/file-tree-visibility";
import type { GitFileStatus } from "@/lib/files/git-types";
import type { Translate } from "@/lib/i18n/types";
import type { SidebarMenuAnchor } from "@/lib/session-sidebar/sidebar-menu-placement";
import { buildSearchTree, type SearchTreeNode } from "@/lib/files/search-tree";

/** Why a listed entry is normally left out; only listings with `hidden=1` report it. */
export type HiddenReason = Exclude<FileTreeHiddenReason, "always">;

export interface FileNode {
  name: string;
  fullPath: string;
  isDir: boolean;
  size: number;
  children?: FileNode[];
  loaded?: boolean;
  outsideLinkTarget?: string;
  outsideLinkEncloses?: boolean;
  hidden?: HiddenReason;
}

export type OpenFileOptions = { sourceSessionId?: string | null; modeHint?: "diff" };
export type OpenFileHandler = (filePath: string, fileName: string, options?: OpenFileOptions) => void;

/** What the sidebar's file keys ask of the explorer (components/FileExplorer.tsx). */
export interface FileExplorerHandle {
  /** Files, or one folder with its subfolders. */
  openUploadPicker: (kind: "files" | "folder") => void;
  /** Starts naming a new folder at the top of the tree. */
  createFolder: () => void;
}

/** A notice for the sidebar's toast. */
export interface FileExplorerToast {
  message: string;
  actions?: { id: string; label: string; onClick: () => void }[];
  /** Stays until dismissed (failed uploads). */
  sticky?: boolean;
  /** Waits for an answer (an upload conflict's Replace or Skip): stays, and later notices wait behind it. */
  question?: boolean;
}

export type UploadPhase = "idle" | "checking" | "uploading";

/** A directory's listing as tree nodes: a folder lists itself when it opens. */
export function fileNodes(dirPath: string, entries: readonly DirectoryEntry[]): FileNode[] {
  return entries.map((entry) => ({
    name: entry.name,
    fullPath: joinFilePath(dirPath, entry.name),
    isDir: entry.isDir,
    size: entry.size,
    children: entry.isDir ? [] : undefined,
    loaded: !entry.isDir,
    outsideLinkTarget: entry.outsideLinkTarget,
    outsideLinkEncloses: entry.outsideLinkEncloses,
    hidden: entry.hidden as HiddenReason | undefined,
  }));
}

/** Whether `target` is `ancestor` or lies inside it. */
export function isSameOrInside(target: string, ancestor: string): boolean {
  const a = normalizeFilePathSlashes(target);
  const b = normalizeFilePathSlashes(ancestor).replace(/\/$/, "");
  return a === b || a.startsWith(`${b}/`);
}

/** A row's menu opens beside it, lined up with its end. */
export function elementAnchor(element: HTMLElement): SidebarMenuAnchor {
  const rect = element.getBoundingClientRect();
  return { kind: "rect", rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }, align: "end" };
}

/** The set with `path` added (`on`) or removed; always a new set. */
export function withPath(paths: ReadonlySet<string>, path: string, on: boolean): Set<string> {
  const next = new Set(paths);
  if (on) next.add(path); else next.delete(path);
  return next;
}

/** A moved or renamed folder's open paths under its new path; the same set when none moved. */
export function remapPaths(paths: Set<string>, from: string, to: string): Set<string> {
  let changed = false;
  const next = new Set<string>();
  for (const path of paths) {
    if (isSameOrInside(path, from)) {
      next.add(to + path.slice(from.length));
      changed = true;
    } else {
      next.add(path);
    }
  }
  return changed ? next : paths;
}

/** Whether the dragged entry may land in `directory`: not its own folder, not inside itself. */
export function canMoveInto(draggingPath: string | null, directory: string): boolean {
  return draggingPath !== null
    && !isSameOrInside(directory, draggingPath)
    && normalizeFilePathSlashes(directory) !== normalizeFilePathSlashes(getFileDirectory(draggingPath));
}

/** The folders a search's matches lie in, each opened in the results' tree. */
export function matchDirectories(cwd: string, relativePaths: readonly string[]): Set<string> {
  const directories = new Set<string>();
  for (const relative of relativePaths) {
    const parts = relative.split("/");
    let path = "";
    for (let index = 0; index < parts.length - 1; index += 1) {
      path = path ? `${path}/${parts[index]}` : parts[index] as string;
      directories.add(joinFilePath(cwd, path));
    }
  }
  return directories;
}

/** The set with every path of `added` in it; the same set when it held them all. */
export function withPaths(paths: Set<string>, added: Iterable<string>): Set<string> {
  let next: Set<string> | null = null;
  for (const path of added) {
    if (paths.has(path) || next?.has(path)) continue;
    next ??= new Set(paths);
    next.add(path);
  }
  return next ?? paths;
}

/** A search's matches as a tree of loaded nodes. */
export function searchResultNodes(cwd: string, relativePaths: string[]): FileNode[] {
  const toFileNode = (node: SearchTreeNode): FileNode => ({
    name: node.name,
    fullPath: joinFilePath(cwd, node.path),
    isDir: node.isDir,
    size: 0,
    children: node.children.map(toFileNode),
    loaded: true,
  });
  return buildSearchTree(relativePaths).map(toFileNode);
}

/** Every folder from a changed file's up to the project's, marked as holding changes. */
export function changedDirectories(cwd: string, files: readonly GitFileStatus[]): Set<string> {
  const directories = new Set<string>();
  const root = normalizeFilePathSlashes(cwd).replace(/\/$/, "");
  for (const status of files) {
    let directory = getFileDirectory(normalizeFilePathSlashes(status.filePath));
    while (directory === root || directory.startsWith(`${root}/`)) {
      directories.add(directory);
      if (directory === root) break;
      const parent = getFileDirectory(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  return directories;
}

/** The changed files by their path inside the project. */
export function changesByRelativePath(cwd: string, files: readonly GitFileStatus[]): Map<string, GitFileStatus> {
  return new Map(files.map((status) => [
    normalizeFilePathSlashes(getRelativeFilePath(status.filePath, cwd)).replace(/^\/+/, ""),
    status,
  ]));
}

/**
 * A changed file's row: the folder part, which shortens first, and the name, which stays whole.
 * In the folder tree the row shows the name alone.
 */
export function changeRowLabel(relativePath: string, fileName: string, treeMode: boolean): { directory: string; name: string } {
  if (treeMode) return { directory: "", name: fileName };
  const slash = relativePath.lastIndexOf("/");
  return slash >= 0
    ? { directory: relativePath.slice(0, slash + 1), name: relativePath.slice(slash + 1) }
    : { directory: "", name: relativePath };
}

/**
 * An upload's result: counts, each failed file with its reason, and notes from reading a dropped
 * folder; the top entries added (an uploaded folder, not each file in it), relative to `directory`.
 */
export function uploadSummary(data: UploadResponse, notes: readonly string[], t: Translate): { parts: string[]; added: Array<{ path: string; isDir: boolean }>; failed: boolean } {
  const uploaded = data.uploaded ?? [];
  const skipped = data.skipped ?? [];
  const errors = data.errors ?? [];
  const parts: string[] = [];
  if (uploaded.length > 0) parts.push(t("files.uploadedCount", { count: uploaded.length }));
  if (skipped.length > 0) parts.push(t("files.skippedCount", { count: skipped.length }));
  if (errors.length > 0) {
    const failures = summarizeNames(
      errors.map((item) => (item.error ? `${item.name} (${item.error})` : item.name)),
      (count) => t("files.moreNames", { count }),
    );
    parts.push(`${t("files.failedCount", { count: errors.length })}: ${failures}`);
  }
  parts.push(...notes);
  return { parts, added: uploadTopEntries(uploaded), failed: errors.length > 0 || notes.length > 0 };
}

/** The question an upload's conflicts ask: which files exist, and which of them cannot be replaced. */
export function conflictQuestion(conflicts: string[], nonReplaceable: string[], t: Translate): string {
  const names = (list: string[]) => summarizeNames(list, (count) => t("files.moreNames", { count }));
  return [
    t("files.conflictSummary", { count: conflicts.length, countSuffix: conflicts.length === 1 ? "" : "s", files: names(conflicts) }),
    ...(nonReplaceable.length > 0 ? [t("files.cannotReplace", { files: names(nonReplaceable) })] : []),
  ].join(" · ");
}
