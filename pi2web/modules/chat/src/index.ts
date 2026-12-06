import type { P2wModule, ServerContext } from "@pi2web/server";
import type { SandboxChoice } from "@pi2web/shared/sandbox-project";
import { agentRoutes } from "./controllers/agent-routes.ts";
import { devRoutes } from "./controllers/dev-page-routes.ts";
import { inputRoutes } from "./controllers/input-routes.ts";
import { modelRoutes } from "./controllers/model-routes.ts";
import { ChatService } from "./services/chat-service.ts";

export interface ChatModuleOptions {
  /** The project's sandbox choice for a new session that names none (the sandbox module's, T8.1/11). */
  sandboxDefault?: (ctx: ServerContext) => (cwd: string) => Promise<SandboxChoice>;
}

export function createChatModule(options: ChatModuleOptions = {}): P2wModule {
  return {
    name: "chat",
    // Prompts carry pasted images as base64.
    bodyLimits: [{ path: /^\/api\/agent\/[^/]+$/, maxBytes: 32 * 1024 * 1024 }],
    routes(app, ctx) {
      const chat = new ChatService(ctx, { sandboxDefault: options.sandboxDefault?.(ctx) });
      chat.watchProcesses();
      agentRoutes(app, chat);
      inputRoutes(app, ctx);
      modelRoutes(app, ctx);
      if (ctx.config.devTools) devRoutes(app);
    },
  };
}

/** Without a project default: new sessions start without the sandbox unless they ask for it. */
export const chatModule: P2wModule = createChatModule();
