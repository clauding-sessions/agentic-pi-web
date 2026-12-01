// Picking a project folder:
// POST /api/cwd/validate { cwd } — the folder becomes an allowed one (the
//   user chose it) and answers with its project.
// GET /api/cwd/browse?path= — the picker: a folder's subfolders, by real path.
// POST /api/cwd/browse { path, name } — a new folder in the one browsed.
// POST /api/default-cwd — makes ~/pi-cwd/YYYYMMDD (local date), selected
//   through validate like any folder. GET /api/home — the home folder.
//
// The picker lists the names of any folder the server's user can read: it is
// how the user reaches a folder the first time (docs/file-access.md). It
// never lists files or reads their contents.
import type { Dirent } from "node:fs";
import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { FileAccessError, sessionFileRoots } from "@pi2web/file-access";
import { expandHome, readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { projectIdentityKey, resolveProject } from "@pi2web/session-files";
import { answer } from "./paths.ts";
import { BrowseQuery, CreateFolderBody, ValidateBody } from "./schemas.ts";

/** `~` and `~/…` as the home folder; anything else must be absolute (the server's own folder means nothing to the user). */
function absolute(path: string, home: string): string {
  const expanded = path === "~" || path.startsWith("~/") ? expandHome(path, home) : path;
  if (!expanded.startsWith("/") || expanded.includes("\0")) throw new FileAccessError(400, "Path must be absolute");
  return resolve(expanded);
}

/** Local calendar date as YYYYMMDD, so the folder matches the user's "today". */
export function localDateStamp(now = new Date()): string {
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
}

async function subfolders(directory: string): Promise<{ name: string; path: string }[]> {
  const entries: Dirent[] = await readdir(directory, { withFileTypes: true });
  const listed = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return { name: entry.name, path };
      // A link to a folder is one; a broken or unreadable link is left out.
      if (!entry.isSymbolicLink()) return null;
      return (await stat(path).then((s) => s.isDirectory(), () => false)) ? { name: entry.name, path } : null;
    }),
  );
  return listed.filter((e): e is { name: string; path: string } => e !== null).sort((a, b) => a.name.localeCompare(b.name));
}

export function cwdRoutes(app: App, ctx: ServerContext): void {
  const roots = sessionFileRoots(ctx);
  const home = ctx.config.home;

  app.post("/api/cwd/validate", (c) =>
    answer(c, async () => {
      const { cwd: raw } = await readJson(c, ValidateBody);
      const cwd = absolute(raw.trim(), home);
      const s = await stat(cwd).catch(() => undefined);
      if (!s) throw new FileAccessError(400, `Directory does not exist: ${raw}`);
      if (!s.isDirectory()) throw new FileAccessError(400, `Path is not a directory: ${raw}`);
      // The user chose it: the file API serves it from now on (until the server stops).
      roots.allow(cwd);
      const project = await resolveProject(cwd);
      return c.json({ success: true, cwd, projectRoot: project.projectRoot, projectKey: projectIdentityKey(project.projectRoot) });
    }),
  );

  app.get("/api/cwd/browse", (c) =>
    answer(c, async () => {
      const { path } = readQuery(c, BrowseQuery);
      const real = await realpath(path ? absolute(path, home) : home).catch(() => undefined);
      if (!real) throw new FileAccessError(404, "Directory does not exist");
      if (!(await stat(real)).isDirectory()) throw new FileAccessError(400, "Path is not a directory");
      const directories = await subfolders(real).catch(() => {
        throw new FileAccessError(403, "Permission denied");
      });
      return c.json({ path: real, parentPath: dirname(real) === real ? null : dirname(real), directories });
    }),
  );

  app.post("/api/cwd/browse", (c) =>
    answer(c, async () => {
      const { path, name } = await readJson(c, CreateFolderBody);
      const folder = name.trim();
      if (!folder || folder === "." || folder === ".." || /[\\/\0]/.test(folder)) throw new FileAccessError(400, "Directory name must be a single folder name");
      const parent = await realpath(absolute(path.trim(), home)).catch(() => undefined);
      if (!parent) throw new FileAccessError(404, "Parent directory does not exist");
      if (!(await stat(parent)).isDirectory()) throw new FileAccessError(400, "Parent path is not a directory");
      try {
        await mkdir(join(parent, folder));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EEXIST") throw new FileAccessError(409, "A file or directory with this name already exists");
        if (code === "EACCES" || code === "EPERM") throw new FileAccessError(403, "Permission denied");
        if (code === "ENAMETOOLONG" || code === "EINVAL") throw new FileAccessError(400, "Directory name is invalid");
        throw error;
      }
      return c.json({ success: true, path: await realpath(join(parent, folder)) });
    }),
  );

  app.post("/api/default-cwd", (c) =>
    answer(c, async () => {
      const cwd = join(home, "pi-cwd", localDateStamp());
      await mkdir(cwd, { recursive: true });
      return c.json({ cwd });
    }),
  );

  app.get("/api/home", (c) => c.json({ home }));
}
