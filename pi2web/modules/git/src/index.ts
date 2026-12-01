import type { P2wModule } from "@pi2web/server";
import { gitRoutes } from "./routes.ts";

export const gitModule: P2wModule = {
  name: "git",
  routes(app, ctx) {
    gitRoutes(app, ctx);
  },
};
