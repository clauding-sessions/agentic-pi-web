// Changing a remote PC's files from the orchestrator (T12.4/3): the same
// routes as for local folders, answered by the PC's runner when the path is
// in the remote namespace, handed on to the local modules otherwise.
//   POST   /api/files/<path>?type=upload|upload-check|mkdir|move|delete  (allow-link is refused)
//   GET    /api/file-index?cwd=&q=   the `@` menu's files
//   GET    /api/worktrees?cwd=  · POST { cwd, branch } · DELETE { cwd, path, force? }
// Registered before the local modules' routes, like workspace-routes.ts.
import type { Context } from "hono";
import { MAX_UPLOAD_TOTAL_BYTES } from "@pi2web/files";
import { fail, readJson, readQuery, readUploadForm, requireJsonBody, ServiceError, type App } from "@pi2web/server";
import type { z } from "zod";
import { AddWorktreeBody, DeleteBody, FileIndexQuery, MkdirBody, MoveBody, RemoveWorktreeBody, UploadCheckBody, WriteQuery } from "../models/schemas.ts";
import type { RemoteTarget } from "../services/device-ask.ts";
import type { RemoteFiles } from "../services/remote-files.ts";
import type { RemoteWorkspace } from "../services/remote-workspace.ts";
import { filePathOf } from "./workspace-routes.ts";

/** The JSON requests on a file path are small; the upload's limit is not theirs. */
const MAX_JSON_BYTES = 1024 * 1024;

export function workspaceWriteRoutes(app: App, workspace: RemoteWorkspace, files: RemoteFiles): void {
  app.post("/api/files/*", async (c, next) => {
    const device = workspace.target(filePathOf(c));
    if (!device) return next();
    const { type, conflict } = readQuery(c, WriteQuery);
    if (type === "upload") {
      const result = await files.upload(device, await readUploadForm(c, MAX_UPLOAD_TOTAL_BYTES), conflict);
      if (result.kind === "conflict") return c.json({ error: "One or more files already exist", conflicts: result.conflicts, nonReplaceable: result.nonReplaceable }, 409);
      const { uploaded, skipped, errors } = result;
      return c.json({ uploaded, skipped, errors }, errors.length > 0 ? 207 : 200);
    }
    if (Number(c.req.header("content-length") ?? 0) > MAX_JSON_BYTES) fail(413, "Request body too large");
    // A link on a remote PC is followed only inside its allowed folders: there is no root to add.
    if (type === "allow-link") throw new ServiceError("forbidden", "A link on a remote PC can only be opened inside its allowed folders.");
    if (type === "mkdir") return c.json({ path: await files.mkdir(device, (await readJson(c, MkdirBody)).name) });
    if (type === "move") {
      const body = await readJson(c, MoveBody);
      return c.json({ path: await files.move(device, body.destination, body.name) });
    }
    if (type === "delete") {
      await readJson(c, DeleteBody);
      await files.delete(device);
      return c.json({ ok: true });
    }
    return c.json(await files.checkUpload(device, (await readJson(c, UploadCheckBody)).paths));
  });

  app.get("/api/file-index", async (c, next) => {
    const query = FileIndexQuery.safeParse(c.req.query());
    const device = query.success ? workspace.target(query.data.cwd) : undefined;
    if (!device || !query.success) return next();
    c.header("Cache-Control", "no-store");
    return c.json(await files.fileIndex(device, query.data.q));
  });

  app.get("/api/worktrees", async (c, next) => {
    const query = FileIndexQuery.safeParse(c.req.query());
    const device = query.success ? workspace.target(query.data.cwd) : undefined;
    if (!device) return next();
    c.header("Cache-Control", "no-store");
    return c.json(await files.worktrees(device));
  });

  app.post("/api/worktrees", async (c, next) => {
    const device = await remoteBody(c, AddWorktreeBody, workspace);
    if (!device) return next();
    return c.json(await files.addWorktree(device.target, device.body.branch));
  });

  app.delete("/api/worktrees", async (c, next) => {
    const device = await remoteBody(c, RemoveWorktreeBody, workspace);
    if (!device) return next();
    await files.removeWorktree(device.target, device.body.path, device.body.force === true);
    return c.json({ success: true });
  });
}

/**
 * A JSON body whose `cwd` is a remote folder; any other is the local route's
 * to answer or refuse (Hono keeps the parsed body, so that route reads it again).
 */
async function remoteBody<T extends { cwd: string }>(c: Context, schema: z.ZodType<T>, workspace: RemoteWorkspace): Promise<{ target: RemoteTarget; body: T } | undefined> {
  requireJsonBody(c);
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (!parsed.success) return undefined;
  const target = workspace.target(parsed.data.cwd);
  return target ? { target, body: parsed.data } : undefined;
}
