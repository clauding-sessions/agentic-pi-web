// The sidebar's management routes:
//   GET/POST /api/sessions/ui-state   pins, archive, project order and names, read times
//   PATCH    /api/sessions/:id        { name } rename
//   DELETE   /api/sessions/:id        delete one
//   POST     /api/sessions/delete     { ids } a project's "Delete all sessions"
//   POST     /api/sessions/stats      { ids } the agent switcher's per-session totals
import { z } from "zod";
import { fail, readJson, type App } from "@pi2web/server";
import { SessionIdSchema } from "../models/schemas.ts";
import { UiStateRequestSchema } from "../models/ui-state-schema.ts";
import { MAX_SESSION_DELETE_IDS } from "../services/delete.ts";
import type { SessionManageService } from "../services/session-manage-service.ts";

/** Most ids one POST /api/sessions/stats takes (the switcher's main session and its subagents). */
export const MAX_SESSION_STATS_IDS = 200;

const idsBody = (max: number) => z.object({ ids: z.array(SessionIdSchema).min(1).max(max) });
const RenameBody = z.object({ name: z.string().max(1000).transform((name) => name.trim()) });

export function manageRoutes(app: App, sessions: SessionManageService): void {
  app.get("/api/sessions/ui-state", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ state: await sessions.uiState() });
  });

  app.post("/api/sessions/ui-state", async (c) => {
    const request = await readJson(c, UiStateRequestSchema);
    c.header("Cache-Control", "no-store");
    return c.json({ state: await sessions.updateUiState(request) });
  });

  app.patch("/api/sessions/:id", async (c) => {
    const id = sessionIdOf(c.req.param("id"));
    const { name } = await readJson(c, RenameBody);
    await sessions.rename(id, name);
    return c.json({ ok: true });
  });

  app.delete("/api/sessions/:id", async (c) => {
    await sessions.delete(sessionIdOf(c.req.param("id")));
    return c.json({ ok: true });
  });

  app.post("/api/sessions/delete", async (c) => {
    const { ids } = await readJson(c, idsBody(MAX_SESSION_DELETE_IDS));
    c.header("Cache-Control", "no-store");
    return c.json(await sessions.deleteMany(ids));
  });

  app.post("/api/sessions/stats", async (c) => {
    const { ids } = await readJson(c, idsBody(MAX_SESSION_STATS_IDS));
    const stats = await sessions.stats(ids);
    c.header("Cache-Control", "no-store");
    return c.json({ stats });
  });
}

function sessionIdOf(id: string): string {
  const parsed = SessionIdSchema.safeParse(id);
  if (!parsed.success) fail(400, "Invalid session id");
  return parsed.data;
}
