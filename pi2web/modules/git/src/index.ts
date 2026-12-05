import type { P2wModule } from "@pi2web/server";
import { localFileScope } from "@pi2web/files";
import { SessionCatalog } from "@pi2web/session-files";
import { gitRoutes } from "./controllers/git-routes.ts";
import { GitService } from "./services/git-service.ts";

export const gitModule: P2wModule = {
  name: "git",
  routes(app, ctx) {
    const catalog = SessionCatalog.shared(ctx.config);
    const scope = localFileScope({
      stateDir: ctx.config.stateDir,
      sessions: () => catalog.list({ allowStale: true }),
      runningCwds: () => ctx.processes.sessions().map((p) => p.cwd),
    });
    gitRoutes(app, new GitService(scope, ctx.config.stateDir), ctx.log);
  },
};
