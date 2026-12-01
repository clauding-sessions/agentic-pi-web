// Choosing a project folder (from Pi Web's cwd, default-cwd, home and
// open-in-explorer routes). `/api/cwd/validate` is where a folder the user
// picked joins the allow-list (PLAN §8 E18); `/api/cwd/browse` lists folder
// names anywhere the server user can read, for the picker.
import { mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  BrowseError,
  createChildDirectory,
  listDirectories,
  normalizeDirectory,
  parentDirectory,
  resolveDirectory,
  type FileAccess,
} from "@pi2web/files";
import { projectIdentityKey, resolveProject } from "@pi2web/session-files";
import { childEnv, fail, jsonError, readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { fileManagerPlatform, isFileManagerSupported, isLoopbackHost, launchFileManager } from "./file-manager.ts";
import { BrowseQuery, CreateFolderBody, OpenInExplorerBody, ValidateCwdBody } from "./schemas.ts";

/** Local calendar date as YYYYMMDD: "Use default directory" gives a fresh folder per day. */
export function localDateStamp(now = new Date()): string {
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
}

export function defaultCwdPath(home: string, now = new Date()): string {
  return join(home, "pi-cwd", localDateStamp(now));
}

const errnoCode = (error: unknown) => (error && typeof error === "object" && "code" in error ? String(error.code) : "");

export function projectRoutes(app: App, ctx: ServerContext, access: FileAccess): void {
  const home = ctx.config.home || homedir();

  app.get("/api/home", (c) => c.json({ home }));

  // The client then selects it through /api/cwd/validate like any other folder.
  app.post("/api/default-cwd", async (c) => {
    const cwd = defaultCwdPath(home);
    await mkdir(cwd, { recursive: true });
    return c.json({ cwd });
  });

  app.post("/api/cwd/validate", async (c) => {
    const { cwd: given } = await readJson(c, ValidateCwdBody);
    const cwd = normalizeDirectory(given.trim(), home);
    const found = await stat(cwd).catch(() => undefined);
    if (!found) fail(400, `Directory does not exist: ${given}`);
    if (!found.isDirectory()) fail(400, `Path is not a directory: ${given}`);
    // The user's choice: browsable from now on, as long as the server runs.
    access.grant(cwd);
    const project = await resolveProject(cwd);
    return c.json({ success: true, cwd, projectRoot: project.projectRoot, projectKey: projectIdentityKey(project.projectRoot) });
  });

  app.get("/api/cwd/browse", async (c) => {
    const { path } = readQuery(c, BrowseQuery);
    let resolved: string;
    try {
      resolved = await resolveDirectory(path?.trim() || home, home);
    } catch {
      fail(404, "Directory does not exist");
    }
    if (!(await stat(resolved)).isDirectory()) fail(400, "Path is not a directory");
    const directories = await listDirectories(resolved).catch((error: unknown) => {
      if (errnoCode(error) === "EACCES" || errnoCode(error) === "EPERM") fail(403, "Permission denied");
      throw error;
    });
    return c.json({ path: resolved, parentPath: parentDirectory(resolved), directories });
  });

  app.post("/api/cwd/browse", async (c) => {
    const { path, name } = await readJson(c, CreateFolderBody);
    try {
      return c.json({ success: true, path: await createChildDirectory(path.trim(), name) });
    } catch (error) {
      if (error instanceof BrowseError) fail(400, error.message);
      const code = errnoCode(error);
      if (code === "EEXIST") fail(409, "A file or directory with this name already exists");
      if (code === "ENOENT") fail(404, "Parent directory does not exist");
      if (code === "EACCES" || code === "EPERM") fail(403, "Permission denied");
      if (code === "EINVAL" || code === "ENAMETOOLONG") fail(400, "Directory name is invalid");
      throw error;
    }
  });

  /** A window on the server's desktop: only for a browser on this machine. */
  const availability = (host: string | undefined) => {
    if (!isLoopbackHost(host)) return { supported: false, reason: "remote" };
    if (!isFileManagerSupported(process.platform)) return { supported: false, reason: "unsupported-platform" };
    return { supported: true, reason: null };
  };

  app.get("/api/open-in-explorer", (c) => c.json({ ...availability(c.req.header("host")), platform: fileManagerPlatform() }));

  app.post("/api/open-in-explorer", async (c) => {
    const { supported, reason } = availability(c.req.header("host"));
    if (!supported) return jsonError(c, 403, reason ?? "unsupported");
    const { cwd, reveal } = await readJson(c, OpenInExplorerBody);
    const target = reveal ?? cwd;
    if (!target) fail(400, "cwd-required");
    // Checked before looking at the path: outside the allow-list is 403 whether or not it exists.
    if (!(await access.allowsExisting(target))) fail(403, "access-denied");
    if (!reveal && !(await stat(target)).isDirectory()) fail(400, "not-a-directory");
    try {
      await launchFileManager(target, Boolean(reveal), childEnv(process.env));
    } catch {
      fail(500, "The file manager could not be started");
    }
    return c.json({ opened: true });
  });
}
