import type { P2wModule } from "@pi2web/server";
import { devRoutes } from "./dev-page.ts";
import { inputRoutes } from "./input-routes.ts";
import { modelRoutes } from "./model-routes.ts";
import { chatRoutes } from "./routes.ts";

export const chatModule: P2wModule = {
  name: "chat",
  // Prompts carry pasted images as base64.
  bodyLimits: [{ path: /^\/api\/agent\/[^/]+$/, maxBytes: 32 * 1024 * 1024 }],
  routes(app, ctx) {
    chatRoutes(app, ctx);
    inputRoutes(app, ctx);
    modelRoutes(app, ctx);
    if (ctx.config.devTools) devRoutes(app);
  },
};
