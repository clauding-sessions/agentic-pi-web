import type { P2wModule } from "@pi2web/server";
import { detailRoutes } from "./detail-routes.ts";
import { createCatalog, listRoutes } from "./routes.ts";

export const sessionsModule: P2wModule = {
  name: "sessions",
  routes(app, ctx) {
    const catalog = createCatalog(ctx);
    // The list's own paths (search) before `/api/sessions/:id`.
    listRoutes(app, ctx, catalog);
    detailRoutes(app, ctx, catalog);
  },
};
