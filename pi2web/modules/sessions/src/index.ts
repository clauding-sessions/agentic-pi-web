import { compress } from "hono/compress";
import type { P2wModule } from "@pi2web/server";
import { detailRoutes } from "./detail-routes.ts";
import { exportRoutes } from "./export.ts";
import { forkRoutes } from "./fork.ts";
import { manageRoutes } from "./manage-routes.ts";
import { listRoutes } from "./routes.ts";
import { sessionState } from "./shared-state.ts";
import { autoTitle, titleRoutes, TitleSettingsStore } from "./title.ts";

export const sessionsModule: P2wModule = {
  name: "sessions",
  // The export opens in a new window; from an installed app's window that is a
  // cross-site navigation without Origin. Its answer is a sandboxed document.
  navigationPaths: [/^\/api\/sessions\/[^/]+\/export$/],
  routes(app, ctx) {
    const { catalog, store } = sessionState(ctx);
    const titles = new TitleSettingsStore(ctx.config.stateDir);
    autoTitle(ctx, catalog, titles);
    // A long list or history is megabytes of JSON; Pi Web had Next compress it.
    // JSON only: images are compressed already, and the SSE stream is not here.
    const json = compress({ contentTypeFilter: /^application\/json/ });
    app.use("/api/sessions", json);
    app.use("/api/sessions/*", json);
    // The list's own paths (search) before `/api/sessions/:id`.
    listRoutes(app, ctx, catalog, store);
    // Before the detail routes: `/api/sessions/ui-state` would otherwise read as a session id.
    manageRoutes(app, ctx, catalog, store);
    titleRoutes(app, titles);
    forkRoutes(app, ctx, catalog);
    exportRoutes(app, ctx);
    detailRoutes(app, ctx, catalog);
  },
};

// The workflow engine's handover (Pi Session node, pruning, CLI sessions): module-workflows gets it from src/modules.ts.
export { sessionOperations, type SessionOperations } from "./workflow-host.ts";
