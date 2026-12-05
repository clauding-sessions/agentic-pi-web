// Routes behind the composer's input functions (T3.4): the full output of a
// `!` command, and pi's queue modes (Settings › General).
//   GET /api/agent/:id/bash-output?path=…[&download=1]  only a log the session's own `!` command names
//   GET /api/queue-modes, PUT /api/queue-modes { steeringMode?, followUpMode? }
import { Readable } from "node:stream";
import { fail, readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { sessionsDir } from "@pi2web/session-files";
import { z } from "zod";
import { QueueModesSchema, SessionIdSchema } from "../models/schemas.ts";
import { MAX_INLINE_BASH_OUTPUT_BYTES, openRegularFileNoFollow, readUtf8FileWithinLimit, sessionBashOutputPath } from "../services/bash-output.ts";
import { applyQueueModes, readQueueModes } from "../services/queue-modes.ts";

const BashOutputQuery = z.object({ path: z.string().min(1).max(4096), download: z.literal("1").optional() });

export function inputRoutes(app: App, ctx: ServerContext): void {
  app.get("/api/agent/:id/bash-output", async (c) => {
    const id = SessionIdSchema.safeParse(c.req.param("id"));
    if (!id.success) fail(400, "Invalid session id");
    const query = readQuery(c, BashOutputQuery);
    const path = await sessionBashOutputPath(await sessionsDir(ctx.config), id.data, query.path);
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
