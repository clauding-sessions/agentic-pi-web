import { compress } from "hono/compress";
import type { P2wModule } from "@pi2web/server";
import { detailRoutes } from "./detail-routes.ts";
import { createCatalog, listRoutes } from "./routes.ts";

export const sessionsModule: P2wModule = {
  name: "sessions",
  routes(app, ctx) {
    const catalog = createCatalog(ctx);
    // A long list or history is megabytes of JSON; Pi Web had Next compress it.
    // JSON only: images are compressed already, and the SSE stream is not here.
    const json = compress({ contentTypeFilter: /^application\/json/ });
    app.use("/api/sessions", json);
    app.use("/api/sessions/*", json);
    // The list's own paths (search) before `/api/sessions/:id`.
    listRoutes(app, ctx, catalog);
    detailRoutes(app, ctx, catalog);
  },
};
