// The file tree, file viewer, folder picker and Git of a remote PC (T12.4):
// the same routes as for local folders, answered from the device when the
// path is in the remote namespace (`/@remote/<device>/…`), handed on to the
// local modules otherwise. These routes are registered before theirs.
// Read only: uploads, new folders, moves, deletes, worktrees and live
// refresh are refused for a remote folder (ABWEICHUNGEN T12.4).
import type { Context } from "hono";
import { FileError, IMAGE_PREVIEW_MAX_BYTES, getImageMime, languageOf, mediaMime, pathFromSegments } from "@pi2web/files";
import { methodAvailable, type Method, type MethodParams, type MethodResult } from "@pi2web/remote-protocol";
import { contentDisposition, fail, requireJsonBody, type App } from "@pi2web/server";
import { isRemotePath, parseRemotePath, remotePath } from "@pi2web/shared/remote-ids";
import { z } from "zod";
import type { RemoteConnections } from "./connections.ts";
import { RemoteRequestError } from "./device-control.ts";

/** A download from a remote PC is put together here before it goes out. */
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;

const ReadQuery = z.object({
  type: z.enum(["list", "read", "download", "meta", "preview", "watch"]).default("list"),
  hidden: z.enum(["0", "1"]).optional(),
  offset: z.string().regex(/^\d{1,15}$/).optional(),
});
const CwdQuery = z.object({ cwd: z.string().min(1).max(4200) });
const DiffQuery = z.object({ cwd: z.string().min(1).max(4200), path: z.string().min(1).max(4200) });
const BrowseQuery = z.object({ path: z.string().max(4200).optional() });
const ValidateBody = z.object({ cwd: z.string().min(1).max(4200) });

export interface WorkspaceDeps {
  connections: RemoteConnections;
  /** The paired, not revoked device's name. */
  deviceName(deviceId: string): string | undefined;
}

export function workspaceRoutes(app: App, deps: WorkspaceDeps): void {
  /** The device and the path there, for a remote path; undefined for a local one (the local route answers). */
  const target = (path: string) => {
    if (!isRemotePath(path)) return undefined;
    const parsed = parseRemotePath(path);
    if (!parsed) fail(400, "Invalid remote path.");
    const name = deps.deviceName(parsed.deviceId);
    if (!name) fail(404, "This remote PC is not paired.");
    return { ...parsed, name };
  };

  const ask = async <M extends Method>(device: { deviceId: string; name: string }, method: M, params: MethodParams<M>): Promise<MethodResult<M>> => {
    const control = deps.connections.control(device.deviceId);
    if (!control.online) fail(503, `${device.name} is not connected.`);
    if (!methodAvailable(method, control.minor)) fail(409, `The runner on ${device.name} is too old for this; update it.`);
    try {
      return await control.request(method, params, REQUEST_TIMEOUT_MS);
    } catch (error) {
      if (!(error instanceof RemoteRequestError)) throw error;
      // The runner's refusals are short and fixed ("Access denied", "Not found"); a timeout says which PC.
      const status = error.code === "not_found" ? 404 : error.code === "not_allowed" ? 403 : error.code === "invalid_params" ? 400 : 502;
      fail(status, error.code === "timeout" ? `${device.name} did not answer in time.` : error.message);
    }
  };

  app.get("/api/files/*", async (c, next) => {
    const device = target(filePathOf(c));
    if (!device) return next();
    const query = ReadQuery.safeParse(c.req.query());
    if (!query.success) fail(400, "Invalid query.");
    const { type, offset } = query.data;
    c.header("Cache-Control", "no-store");
    if (type === "list") {
      const listed = await ask(device, "files.list", { path: device.path, hidden: query.data.hidden === "1" });
      return c.json({ entries: listed.entries, path: remotePath(device.deviceId, device.path) });
    }
    if (type === "watch" || type === "preview") fail(409, type === "watch" ? "Live refresh is not available for a remote file." : "No preview for a remote file of this type.");
    if (type === "meta") {
      const end = await ask(device, "files.bytes", { path: device.path, offset: Number.MAX_SAFE_INTEGER });
      return c.json({ size: end.size, mtime: end.mtime, language: languageOf(device.path), mime: mediaMime(device.path) ?? "text/plain", previewKind: null });
    }
    const mime = mediaMime(device.path);
    if (type === "read" && !mime) {
      const chunk = await ask(device, "files.text", { path: device.path, offset: Number(offset ?? 0) });
      return c.json({ content: chunk.content, nextOffset: chunk.nextOffset, truncated: chunk.truncated, binary: chunk.binary, language: languageOf(device.path), size: chunk.size, mtime: chunk.mtime });
    }
    const limit = type === "read" && getImageMime(device.path) ? IMAGE_PREVIEW_MAX_BYTES : MAX_DOWNLOAD_BYTES;
    const body = await readAll(device, limit, (at) => ask(device, "files.bytes", { path: device.path, offset: at }));
    const name = device.path.split("/").pop() || "download";
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": type === "download" ? "application/octet-stream" : (mime ?? "application/octet-stream"),
        "Content-Length": String(body.length),
        "Content-Disposition": contentDisposition(type === "download" ? "attachment" : "inline", name, "download"),
        "X-Content-Type-Options": "nosniff",
        // A remote SVG is a document only in a sandbox without script.
        "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'",
      },
    });
  });

  app.post("/api/files/*", async (c, next) => {
    if (!target(filePathOf(c))) return next();
    fail(409, "Files of a remote PC are read only here.");
  });

  app.get("/api/git/status", async (c, next) => {
    const device = remoteQuery(c, CwdQuery, (q) => target(q.cwd));
    if (!device) return next();
    const status = await ask(device, "git.status", { cwd: device.path });
    const named = (path: string) => remotePath(device.deviceId, path);
    return c.json({ ...status, repositoryRoot: status.repositoryRoot ? named(status.repositoryRoot) : null, files: status.files.map((f) => ({ ...f, filePath: named(f.filePath) })) });
  });

  app.get("/api/git/diff", async (c, next) => {
    const query = DiffQuery.safeParse(c.req.query());
    if (!query.success || !isRemotePath(query.data.cwd)) return next();
    const device = target(query.data.cwd);
    const file = parseRemotePath(query.data.path);
    if (!device || !file || file.deviceId !== device.deviceId) fail(400, "Invalid remote path.");
    return c.json(await ask(device, "git.diff", { cwd: device.path, path: file.path }));
  });

  // A remote PC's worktrees are not managed from here: its folder is its own project.
  app.get("/api/worktrees", async (c, next) => {
    const device = remoteQuery(c, CwdQuery, (q) => target(q.cwd));
    if (!device) return next();
    const cwd = remotePath(device.deviceId, device.path);
    return c.json({ projectRoot: cwd, projectKey: cwd, isGit: false, isTopLevel: true, currentWorktreePath: null, worktrees: [] });
  });

  app.get("/api/file-index", async (c, next) => {
    const device = remoteQuery(c, CwdQuery, (q) => target(q.cwd));
    if (!device) return next();
    return c.json(c.req.query("q") ? { matches: [] } : { files: [], truncated: false });
  });

  app.post("/api/cwd/validate", async (c, next) => {
    // The same refusal as the local route's readJson; Hono keeps the parsed body, so that route reads it again when this one hands on.
    requireJsonBody(c);
    const body = ValidateBody.safeParse(await c.req.json().catch(() => undefined));
    const device = body.success ? target(body.data.cwd) : undefined;
    if (!device) return next();
    // The runner checks the folder for real when the session starts; here it must look like one of its allowed folders.
    const folders = deps.connections.control(device.deviceId).status?.folders ?? [];
    if (!folders.some((folder) => device.path === folder || device.path.startsWith(`${folder}/`))) fail(400, "The folder is not one of the allowed folders of the remote PC.");
    const named = remotePath(device.deviceId, device.path);
    return c.json({ success: true, cwd: named, projectRoot: named, projectKey: named });
  });

  app.get("/api/cwd/browse", async (c, next) => {
    const query = BrowseQuery.safeParse(c.req.query());
    const path = query.success ? query.data.path : undefined;
    const device = path ? target(path) : undefined;
    if (!device) return next();
    const folders = deps.connections.control(device.deviceId).status?.folders ?? [];
    const top = remotePath(device.deviceId, "/");
    // The PC's own top: its allowed folders, nothing above them.
    if (device.path === "/") return c.json({ path: top, parentPath: null, directories: folders.map((f) => ({ name: f, path: remotePath(device.deviceId, f) })) });
    const listed = await ask(device, "files.list", { path: device.path, hidden: false });
    const parent = device.path.slice(0, device.path.lastIndexOf("/")) || "/";
    const insideParent = folders.some((f) => parent === f || parent.startsWith(`${f}/`));
    return c.json({
      path: remotePath(device.deviceId, device.path),
      parentPath: insideParent ? remotePath(device.deviceId, parent) : top,
      directories: listed.entries.filter((e) => e.isDir).map((e) => ({ name: e.name, path: remotePath(device.deviceId, `${device.path}/${e.name}`) })),
    });
  });
}

/** The path in the URL; a refused one (`..`, an encoded `/`) answers with its own status, as the local routes do. */
function filePathOf(c: Context): string {
  try {
    return pathFromSegments(new URL(c.req.url).pathname.slice("/api/files/".length).split("/"));
  } catch (error) {
    if (error instanceof FileError) fail(error.status, error.message);
    throw error;
  }
}

function remoteQuery<T, R>(c: Context, schema: z.ZodType<T>, pick: (query: T) => R): R | undefined {
  const parsed = schema.safeParse(c.req.query());
  return parsed.success ? pick(parsed.data) : undefined;
}

async function readAll(
  device: { name: string },
  limit: number,
  read: (offset: number) => Promise<{ data: string; size: number; eof: boolean }>,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let offset = 0;
  for (;;) {
    const chunk = await read(offset);
    if (chunk.size > limit) fail(413, `The file on ${device.name} is too large to show here.`);
    const bytes = Buffer.from(chunk.data, "base64");
    chunks.push(bytes);
    offset += bytes.length;
    if (offset > limit) fail(413, `The file on ${device.name} is too large to show here.`);
    if (chunk.eof || bytes.length === 0) return Buffer.concat(chunks);
  }
}
