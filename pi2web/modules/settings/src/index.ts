import { FileAccess } from "@pi2web/files";
import { sessionFolders, sessionsDir } from "@pi2web/session-files";
import type { P2wModule } from "@pi2web/server";
import { trustRoutes } from "./routes.ts";

export const settingsModule: P2wModule = {
  name: "settings",
  routes(app, ctx) {
    const access = new FileAccess(sessionFolders(() => sessionsDir(ctx.config), () => ctx.processes.sessions().map((p) => p.cwd)));
    trustRoutes(app, ctx, access);
  },
};
