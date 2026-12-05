// The file tree, file viewer, folder picker and Git of a remote PC (T12.4):
// the same routes as for local folders, answered from the device when the
// path is in the remote namespace (`/@remote/<device>/…`), handed on to the
// local modules otherwise. These routes are registered before theirs.
import type { Context } from "hono";
import { pathFromSegments } from "@pi2web/files";
import { contentDisposition, readQuery, requireJsonBody, ServiceError, type App } from "@pi2web/server";
import { isRemotePath } from "@pi2web/shared/remote-ids";
import type { z } from "zod";
import { BrowseQuery, CwdQuery, DiffQuery, FileQuery } from "../models/schemas.ts";
import type { RemoteWorkspace } from "../services/remote-workspace.ts";

export function workspaceRoutes(app: App, workspace: RemoteWorkspace): void {
  app.get("/api/files/*", async (c, next) => {
    const device = workspace.target(filePathOf(c));
    if (!device) return next();
    const { type, hidden, offset } = readQuery(c, FileQuery);
    c.header("Cache-Control", "no-store");
    if (type === "list") return c.json(await workspace.list(device, hidden === "1"));
    if (type === "watch") throw new ServiceError("conflict", "Live refresh is not available for a remote file.");
    if (type === "preview") throw new ServiceError("conflict", "No preview for a remote file of this type.");
    if (type === "meta") return c.json(await workspace.meta(device));
    // Text comes in chunks; a media file is shown from its bytes.
    if (type === "read" && !workspace.isMedia(device)) return c.json(await workspace.text(device, Number(offset ?? 0)));
    const file = await workspace.bytes(device, type === "download" ? "download" : "show");
    return new Response(new Uint8Array(file.body), {
      headers: {
        "Content-Type": type === "download" ? "application/octet-stream" : (file.mime ?? "application/octet-stream"),
        "Content-Length": String(file.body.length),
        "Content-Disposition": contentDisposition(type === "download" ? "attachment" : "inline", file.name, "download"),
        "X-Content-Type-Options": "nosniff",
        // A remote SVG is a document only in a sandbox without script.
        "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'",
      },
    });
  });

  app.post("/api/files/*", async (c, next) => {
    if (!workspace.target(filePathOf(c))) return next();
    throw new ServiceError("conflict", "Files of a remote PC are read only here.");
  });

  app.get("/api/git/status", async (c, next) => {
    const device = remoteQuery(c, CwdQuery, (q) => workspace.target(q.cwd));
    if (!device) return next();
    return c.json(await workspace.gitStatus(device));
  });

  app.get("/api/git/diff", async (c, next) => {
    const query = DiffQuery.safeParse(c.req.query());
    if (!query.success || !isRemotePath(query.data.cwd)) return next();
    const device = workspace.target(query.data.cwd);
    if (!device) return next();
    return c.json(await workspace.gitDiff(device, query.data.path));
  });

  app.get("/api/worktrees", async (c, next) => {
    const device = remoteQuery(c, CwdQuery, (q) => workspace.target(q.cwd));
    if (!device) return next();
    return c.json(workspace.worktrees(device));
  });

  app.get("/api/file-index", async (c, next) => {
    const device = remoteQuery(c, CwdQuery, (q) => workspace.target(q.cwd));
    if (!device) return next();
    return c.json(c.req.query("q") ? { matches: [] } : { files: [], truncated: false });
  });

  app.post("/api/cwd/validate", async (c, next) => {
    // The same refusal as the local route's readJson; Hono keeps the parsed body, so that route reads it again when this one hands on.
    requireJsonBody(c);
    const body = CwdQuery.safeParse(await c.req.json().catch(() => undefined));
    const device = body.success ? workspace.target(body.data.cwd) : undefined;
    if (!device) return next();
    return c.json(workspace.validateFolder(device));
  });

  app.get("/api/cwd/browse", async (c, next) => {
    const device = remoteQuery(c, BrowseQuery, (q) => (q.path ? workspace.target(q.path) : undefined));
    if (!device) return next();
    return c.json(await workspace.browse(device));
  });
}

/** The path in the URL; a refused one (`..`, an encoded `/`) answers with its own status, as the local routes do. */
function filePathOf(c: Context): string {
  return pathFromSegments(new URL(c.req.url).pathname.slice("/api/files/".length).split("/"));
}

/** A query that is not a remote one's is the local route's to answer, or refuse. */
function remoteQuery<T, R>(c: Context, schema: z.ZodType<T>, pick: (query: T) => R): R | undefined {
  const parsed = schema.safeParse(c.req.query());
  return parsed.success ? pick(parsed.data) : undefined;
}
