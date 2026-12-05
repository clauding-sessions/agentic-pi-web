import type { P2wModule } from "@pi2web/server";
import { compressSessionJson } from "./controllers/compression.ts";
import { detailRoutes } from "./controllers/detail-routes.ts";
import { exportRoutes } from "./controllers/export-routes.ts";
import { forkRoutes } from "./controllers/fork-routes.ts";
import { listRoutes } from "./controllers/list-routes.ts";
import { manageRoutes } from "./controllers/manage-routes.ts";
import { titleRoutes } from "./controllers/title-routes.ts";
import { TitleSettingsStore } from "./models/title-settings-store.ts";
import { autoTitle } from "./services/auto-title.ts";
import { SessionDetailService } from "./services/session-detail-service.ts";
import { SessionExportService } from "./services/session-export.ts";
import { SessionForkService } from "./services/session-fork.ts";
import { SessionListService } from "./services/session-list-service.ts";
import { SessionManageService } from "./services/session-manage-service.ts";
import { sessionState } from "./services/shared-state.ts";

export const sessionsModule: P2wModule = {
  name: "sessions",
  // The export opens in a new window; from an installed app's window that is a
  // cross-site navigation without Origin. Its answer is a sandboxed document.
  navigationPaths: [/^\/api\/sessions\/[^/]+\/export$/],
  routes(app, ctx) {
    const { catalog, store } = sessionState(ctx);
    const titles = new TitleSettingsStore(ctx.config.stateDir);
    autoTitle(ctx, catalog, titles);
    compressSessionJson(app);
    // The list's own paths (search) before `/api/sessions/:id`.
    listRoutes(app, new SessionListService(ctx, catalog, store));
    // Before the detail routes: `/api/sessions/ui-state` would otherwise read as a session id.
    manageRoutes(app, new SessionManageService(ctx, catalog, store));
    titleRoutes(app, titles);
    forkRoutes(app, new SessionForkService(ctx, catalog));
    exportRoutes(app, new SessionExportService(ctx));
    detailRoutes(app, new SessionDetailService(ctx, catalog));
  },
};

// The workflow engine's handover (Pi Session node, pruning, CLI sessions): module-workflows gets it from src/modules.ts.
export { sessionOperations, type SessionOperations } from "./services/workflow-host.ts";
