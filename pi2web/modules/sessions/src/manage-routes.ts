// The sidebar's management routes: pins, archive, project order and names,
// read times (`/api/sessions/ui-state`), rename, delete, and the agent
// switcher's per-session totals (`/api/sessions/stats`).
import { z } from "zod";
import {
  computeSessionStats,
  computeSessionTotalActiveMs,
  getSessionSettings,
  sideOwnEntries,
  type SessionCatalog,
} from "@pi2web/session-files";
import { MAX_PROJECT_NAMES, storedProjectName } from "@pi2web/shared/ui-state";
import { fail, readJson, type App, type ServerContext } from "@pi2web/server";
import { deleteSessions, MAX_SESSION_DELETE_IDS } from "./delete.ts";
import { readLiveSession } from "./live.ts";
import { renameSession } from "./rename.ts";
import { SessionIdSchema } from "./schemas.ts";
import { UiStateRequestSchema } from "./ui-state-schema.ts";
import { UiStateLockedError, type UiStateStore } from "./ui-state-store.ts";

/** Most ids one POST /api/sessions/stats takes (the switcher's main session and its subagents). */
export const MAX_SESSION_STATS_IDS = 200;

const idsBody = (max: number) => z.object({ ids: z.array(SessionIdSchema).min(1).max(max) });
const RenameBody = z.object({ name: z.string().max(1000).transform((name) => name.trim()) });

function parseId(id: string): string {
  const parsed = SessionIdSchema.safeParse(id);
  if (!parsed.success) fail(400, "Invalid session id");
  return parsed.data;
}

export function manageRoutes(app: App, ctx: ServerContext, catalog: SessionCatalog, store: UiStateStore): void {
  app.get("/api/sessions/ui-state", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ state: await store.read() });
  });

  app.post("/api/sessions/ui-state", async (c) => {
    const request = await readJson(c, UiStateRequestSchema);
    c.header("Cache-Control", "no-store");
    let state;
    try {
      state = await store.update(request);
    } catch (error) {
      if (error instanceof UiStateLockedError) fail(409, "The sidebar state is locked by another process");
      throw error;
    }
    // A name with no room left was not stored: say so, rather than answer with a state that quietly lacks it.
    if (request.action === "rename-project" && request.name !== null && storedProjectName(state, request.projectKey) !== request.name) {
      fail(409, `No room for another project name (at most ${MAX_PROJECT_NAMES})`);
    }
    return c.json({ state });
  });

  app.patch("/api/sessions/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    const { name } = await readJson(c, RenameBody);
    if (!(await renameSession(ctx, id, name))) fail(404, "Session not found");
    catalog.invalidate();
    return c.json({ ok: true });
  });

  app.delete("/api/sessions/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    if (ctx.remote?.ownsSession(id)) fail(409, "A remote PC's sessions are deleted on that PC.");
    const { missing } = await deleteSessions(ctx, catalog, store, [id]);
    if (missing.length > 0) fail(404, "Session not found");
    return c.json({ ok: true });
  });

  app.post("/api/sessions/delete", async (c) => {
    const { ids } = await readJson(c, idsBody(MAX_SESSION_DELETE_IDS));
    c.header("Cache-Control", "no-store");
    return c.json(await deleteSessions(ctx, catalog, store, ids, { keepRunning: true }));
  });

  // Reads like GET /api/sessions/:id (the file plus what pi has not written) and never starts pi.
  app.post("/api/sessions/stats", async (c) => {
    const { ids } = await readJson(c, idsBody(MAX_SESSION_STATS_IDS));
    const stats: Record<string, unknown> = {};
    for (const id of new Set(ids)) {
      try {
        const session = await readLiveSession(ctx, id);
        if (!session) continue;
        const { entries, leafId } = session.contents;
        const own = sideOwnEntries(entries);
        const totals = computeSessionStats(own);
        stats[id] = {
          tokens: totals.tokens,
          cost: totals.cost,
          toolCalls: totals.toolCalls,
          totalActiveMs: computeSessionTotalActiveMs(own),
          ...getSessionSettings([...entries], leafId),
        };
      } catch {
        // Malformed or concurrently removed: left out.
      }
    }
    c.header("Cache-Control", "no-store");
    return c.json({ stats });
  });
}
