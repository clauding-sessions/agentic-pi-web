// Routes behind the composer's input functions (T3.4): the full output of a
// `!` command, and pi's queue modes (Settings › General).
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { fail, readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { z } from "zod";
import { MAX_INLINE_BASH_OUTPUT_BYTES, isBashOutputReferenced, openRegularFileNoFollow, readUtf8FileWithinLimit, resolveBashOutputPath } from "./bash-output.ts";
import { QueueModesSchema, applyQueueModes, readQueueModes } from "./queue-modes.ts";
import { SessionIdSchema } from "./schemas.ts";
import { findSessionFile, readSessionFile, sessionsDir } from "@pi2web/session-files";

const BashOutputQuery = z.object({ path: z.string().min(1).max(4096), download: z.literal("1").optional() });

export function inputRoutes(app: App, ctx: ServerContext): void {
  // GET /api/agent/:id/bash-output?path=…[&download=1]: only a log the session's own `!` command names.
  app.get("/api/agent/:id/bash-output", async (c) => {
    const id = SessionIdSchema.safeParse(c.req.param("id"));
    if (!id.success) fail(400, "Invalid session id");
    const query = readQuery(c, BashOutputQuery);
    // pi runs with the server's environment, so its temp directory is ours.
    const path = resolveBashOutputPath(query.path, tmpdir());
    if (!path) fail(400, "Invalid path");
    const file = await findSessionFile(await sessionsDir(ctx.config), id.data);
    const entries = file ? (await readSessionFile(file.path).catch(() => undefined))?.entries : undefined;
    if (!entries || !isBashOutputReferenced(entries, path)) fail(403, "Forbidden");
    c.header("Cache-Control", "no-store");
    try {
      if (query.download) {
        const { handle } = await openRegularFileNoFollow(path);
        c.header("Content-Type", "text/plain; charset=utf-8");
        c.header("Content-Disposition", 'attachment; filename="bash-output.log"');
        return c.body(Readable.toWeb(handle.createReadStream()) as ReadableStream<Uint8Array>);
      }
      const result = await readUtf8FileWithinLimit(path);
      if (result.tooLarge) {
        return c.json({ error: "Output too large to show", data: { size: result.size, maxBytes: MAX_INLINE_BASH_OUTPUT_BYTES } }, 413);
      }
      return c.json({ success: true, data: { output: result.content } });
    } catch {
      return c.json({ error: "Full output unavailable" }, 404);
    }
  });

  app.get("/api/queue-modes", async (c) => c.json(await readQueueModes(ctx.config.piAgentDir)));

  app.put("/api/queue-modes", async (c) => {
    const update = await readJson(c, QueueModesSchema);
    return c.json(await applyQueueModes(ctx, update));
  });
}
