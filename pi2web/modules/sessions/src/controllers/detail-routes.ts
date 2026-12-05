// One session (`GET /api/sessions/:id`), older pages of its history
// (`/context`), and the bodies a page left out (`/entries/:entryId/thinking`,
// `/entries/:entryId/tool-result-image`).
import { fail, readQuery, type App } from "@pi2web/server";
import { BlockQuery, ContextQuery, DetailQuery, EntryIdSchema, SessionIdSchema } from "../models/schemas.ts";
import type { SessionDetailService } from "../services/session-detail-service.ts";

export function detailRoutes(app: App, sessions: SessionDetailService): void {
  app.get("/api/sessions/:id", async (c) => {
    const id = sessionIdOf(c.req.param("id"));
    const query = readQuery(c, DetailQuery);
    return c.json(
      await sessions.detail(id, {
        force: query.force === "1",
        tail: query.tail,
        tree: query.tree,
        deferThinking: query.deferThinking !== undefined,
        deferMedia: query.deferMedia !== undefined,
      }),
    );
  });

  app.get("/api/sessions/:id/context", async (c) => {
    const id = sessionIdOf(c.req.param("id"));
    const query = readQuery(c, ContextQuery);
    return c.json(
      await sessions.contextPage(id, {
        leafId: query.leafId,
        before: query.before,
        tail: query.tail,
        deferThinking: query.deferThinking !== undefined,
        deferMedia: query.deferMedia !== undefined,
      }),
    );
  });

  app.get("/api/sessions/:id/entries/:entryId/thinking", async (c) => {
    const { id, entryId } = entryParams(c);
    const { blockIndex } = readQuery(c, BlockQuery);
    return c.json({ thinking: await sessions.thinking(id, entryId, blockIndex) });
  });

  app.get("/api/sessions/:id/entries/:entryId/tool-result-image", async (c) => {
    const { id, entryId } = entryParams(c);
    const { blockIndex } = readQuery(c, BlockQuery);
    const { mime, bytes } = await sessions.toolResultImage(id, entryId, blockIndex);
    return new Response(bytes, {
      headers: {
        "Content-Type": mime,
        "Content-Length": String(bytes.byteLength),
        "X-Content-Type-Options": "nosniff",
        // pi only appends: an entry's block names these bytes for good.
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    });
  });
}

function sessionIdOf(id: string): string {
  const parsed = SessionIdSchema.safeParse(id);
  if (!parsed.success) fail(400, "Invalid session id");
  return parsed.data;
}

function entryParams(c: { req: { param(name: string): string } }): { id: string; entryId: string } {
  const entryId = EntryIdSchema.safeParse(c.req.param("entryId"));
  if (!entryId.success) fail(400, "Invalid entry id");
  return { id: sessionIdOf(c.req.param("id")), entryId: entryId.data };
}
