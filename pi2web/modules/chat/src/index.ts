import type { P2wModule } from "@pi2web/server";
import { agentRoutes } from "./controllers/agent-routes.ts";
import { devRoutes } from "./controllers/dev-page-routes.ts";
import { inputRoutes } from "./controllers/input-routes.ts";
import { modelRoutes } from "./controllers/model-routes.ts";
import { ChatService } from "./services/chat-service.ts";

export const chatModule: P2wModule = {
  name: "chat",
  // Prompts carry pasted images as base64.
  bodyLimits: [{ path: /^\/api\/agent\/[^/]+$/, maxBytes: 32 * 1024 * 1024 }],
  routes(app, ctx) {
    const chat = new ChatService(ctx);
    chat.watchProcesses();
    agentRoutes(app, chat);
    inputRoutes(app, ctx);
    modelRoutes(app, ctx);
    if (ctx.config.devTools) devRoutes(app);
  },
};
