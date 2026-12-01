import type { P2wModule } from "@pi2web/server";
import { createFileAccess } from "./roots.ts";
import { gitRoutes, worktreeRoutes } from "./routes.ts";

export const gitModule: P2wModule = {
  name: "git",
  routes(app, ctx) {
    const access = createFileAccess(ctx);
    gitRoutes(app, access);
    worktreeRoutes(app, access);
  },
};
