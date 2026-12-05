// Choosing a project folder (PLAN §8 E18: a picked folder becomes a file
// root), the picker's folders anywhere on the disk, a new folder there, and
// the day's `~/pi-cwd/YYYYMMDD`. Login means the rights of the server's user
// (SECURITY.md), so the picker may show any folder that user can read.
import type { Dirent } from "node:fs";
import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { invalidNameError, type ChosenFolders } from "@pi2web/files";
import { ServiceError } from "@pi2web/server";
import { projectIdentityKey, resolveProject } from "@pi2web/session-files";

/** `~` and `~/…` as pi expands them; anything else must be absolute (a path relative to the server's folder means nothing to the user). */
export function expandFolder(value: string, home: string): string {
  const trimmed = value.trim();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/")) return resolve(home, trimmed.slice(2));
  if (!isAbsolute(trimmed) || trimmed.includes("\0")) throw new ServiceError("invalid", "Path must be absolute");
  return resolve(trimmed);
}

/** The day's folder in local time, so it matches the user's "today". */
export function defaultFolder(home: string, now = new Date()): string {
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  return join(home, "pi-cwd", stamp);
}

export class FolderService {
  readonly home: string;
  readonly #chosen: ChosenFolders;

  constructor(home: string, chosen: ChosenFolders) {
    this.home = home;
    this.#chosen = chosen;
  }

  /** A folder the user picked: it becomes a file root. */
  async choose(value: string) {
    const cwd = expandFolder(value, this.home);
    if (!(await stat(cwd).catch(() => undefined))) throw new ServiceError("invalid", "Folder not found");
    if (!(await isFolder(cwd))) throw new ServiceError("invalid", "Not a folder");
    await this.#chosen.add(cwd);
    const project = await resolveProject(cwd);
    return { cwd, projectRoot: project.projectRoot, projectKey: projectIdentityKey(project.projectRoot) };
  }

  /** The subfolders of `path` (default: home), for the picker. */
  async browse(path: string | undefined) {
    let resolved: string;
    try {
      resolved = await realpath(path ? expandFolder(path, this.home) : this.home);
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError("not_found", "Folder not found");
    }
    if (!(await isFolder(resolved))) throw new ServiceError("invalid", "Not a folder");
    const directories = await listFolders(resolved).catch(() => {
      throw new ServiceError("forbidden", "Permission denied");
    });
    return { path: resolved, parentPath: dirname(resolved) === resolved ? null : dirname(resolved), directories };
  }

  /** A new folder `name` inside `parentPath`; answers its real path. */
  async create(parentPath: string, rawName: string): Promise<string> {
    const name = rawName.trim();
    if (invalidNameError(name)) throw new ServiceError("invalid", "Folder name must be a single folder name");
    let parent: string;
    try {
      parent = await realpath(expandFolder(parentPath, this.home));
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError("not_found", "Parent folder not found");
    }
    if (!(await isFolder(parent))) throw new ServiceError("invalid", "Parent path is not a folder");
    const created = join(parent, name);
    try {
      await mkdir(created);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw new ServiceError("conflict", "A file or folder with this name already exists");
      if (code === "EACCES" || code === "EPERM") throw new ServiceError("forbidden", "Permission denied");
      throw error;
    }
    return realpath(created);
  }

  /** The day's folder, created when missing. */
  async today(): Promise<string> {
    const cwd = defaultFolder(this.home);
    await mkdir(cwd, { recursive: true });
    return cwd;
  }
}

async function isFolder(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isDirectory() ?? false;
}

/** Subfolders, links to folders included (by their name here); broken or unreadable entries left out. */
async function listFolders(directory: string): Promise<{ name: string; path: string }[]> {
  const entries: Dirent[] = await readdir(directory, { withFileTypes: true });
  const folders = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return { name: entry.name, path };
      return entry.isSymbolicLink() && (await isFolder(path)) ? { name: entry.name, path } : null;
    }),
  );
  return folders.filter((f): f is { name: string; path: string } => f !== null).sort((a, b) => a.name.localeCompare(b.name));
}
