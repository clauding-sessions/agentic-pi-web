// The session list, its version and the running sessions, and search. Paths
// and JSON shapes follow the API contract (docs/api-contract.md), so the
// sidebar reads them unchanged. `/api/agent/running` lives here because its
// `sessionListVersion` must be the list's own: the sidebar compares the two.
//   GET /api/agent/running, GET /api/sessions?force=&summary=, GET /api/sessions/search?q=
import { readQuery, type App } from "@pi2web/server";
import { ListQuery, SearchQuery } from "../models/schemas.ts";
import type { SessionListService } from "../services/session-list-service.ts";

export function listRoutes(app: App, sessions: SessionListService): void {
  app.get("/api/agent/running", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await sessions.runningSnapshot());
  });

  app.get("/api/sessions", async (c) => {
    const { force, summary } = readQuery(c, ListQuery);
    const list = await sessions.list({ force: force === "1", summary: summary === "1" });
    c.header("Cache-Control", "no-store");
    return c.json(list);
  });

  app.get("/api/sessions/search", async (c) => {
    const { q } = readQuery(c, SearchQuery);
    c.header("Cache-Control", "no-store");
    return c.json(await sessions.search(q, c.req.raw.signal));
  });
}
