// Choosing a project folder: POST /api/cwd/validate { cwd } (a picked folder
// becomes a file root, PLAN §8 E18), GET /api/cwd/browse?path= the picker's
// folders anywhere on the disk, POST /api/cwd/browse { path, name } a new
// folder there, POST /api/default-cwd the day's `~/pi-cwd/YYYYMMDD`, GET
// /api/home. Login means the rights of the server's user (SECURITY.md), so
// the picker may show any folder that user can read.
import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { Dirent } from "node:fs";
import { invalidNameError, type ChosenFolders } from "@pi2web/files";
import { fail, readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { projectIdentityKey, resolveProject } from "@pi2web/session-files";
import { BrowseQuery, CreateFolderBody, ValidateBody } from "./schemas.ts";

/** `~` and `~/…` as pi expands them; anything else must be absolute (a path relative to the server's folder means nothing to the user). */
export function expandFolder(value: string, home: string): string {
  const trimmed = value.trim();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/")) return resolve(home, trimmed.slice(2));
  if (!isAbsolute(trimmed) || trimmed.includes("\0")) fail(400, "Path must be absolute");
  return resolve(trimmed);
}

/** The day's folder in local time, so it matches the user's "today". */
export function defaultFolder(home: string, now = new Date()): string {
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  return join(home, "pi-cwd", stamp);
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

export function folderRoutes(app: App, ctx: ServerContext, chosen: ChosenFolders): void {
  const home = ctx.config.home;

  app.post("/api/cwd/validate", async (c) => {
    const cwd = expandFolder((await readJson(c, ValidateBody)).cwd, home);
    if (!(await stat(cwd).catch(() => undefined))) fail(400, "Folder not found");
    if (!(await isFolder(cwd))) fail(400, "Not a folder");
    await chosen.add(cwd);
    const project = await resolveProject(cwd);
    return c.json({ success: true, cwd, projectRoot: project.projectRoot, projectKey: projectIdentityKey(project.projectRoot) });
  });

  app.get("/api/cwd/browse", async (c) => {
    c.header("Cache-Control", "no-store");
    const { path } = readQuery(c, BrowseQuery);
    let resolved: string;
    try {
      resolved = await realpath(path ? expandFolder(path, home) : home);
    } catch {
      fail(404, "Folder not found");
    }
    if (!(await isFolder(resolved))) fail(400, "Not a folder");
    const directories = await listFolders(resolved).catch(() => fail(403, "Permission denied"));
    return c.json({ path: resolved, parentPath: dirname(resolved) === resolved ? null : dirname(resolved), directories });
  });

  app.post("/api/cwd/browse", async (c) => {
    const body = await readJson(c, CreateFolderBody);
    const name = body.name.trim();
    if (invalidNameError(name)) fail(400, "Folder name must be a single folder name");
    let parent: string;
    try {
      parent = await realpath(expandFolder(body.path, home));
    } catch {
      fail(404, "Parent folder not found");
    }
    if (!(await isFolder(parent))) fail(400, "Parent path is not a folder");
    const created = join(parent, name);
    try {
      await mkdir(created);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") fail(409, "A file or folder with this name already exists");
      if (code === "EACCES" || code === "EPERM") fail(403, "Permission denied");
      throw error;
    }
    return c.json({ success: true, path: await realpath(created) });
  });

  app.post("/api/default-cwd", async (c) => {
    const cwd = defaultFolder(home);
    await mkdir(cwd, { recursive: true });
    return c.json({ cwd });
  });

  app.get("/api/home", (c) => c.json({ home }));
}
