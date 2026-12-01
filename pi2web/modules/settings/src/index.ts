import type { P2wModule } from "@pi2web/server";
import { projectTrustRoutes } from "./project-trust.ts";

export const settingsModule: P2wModule = {
  name: "settings",
  routes(app, ctx) {
    projectTrustRoutes(app, ctx);
  },
};
