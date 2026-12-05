// Settings › Sandbox (T8.1, PLAN §8 E37): the folders a sandboxed session's
// tools may read or write besides the project, answered to every pi's bridge
// when it sets its sandbox up, and each project's choice for new sessions.
// Turning the sandbox on or off per session is the chat module's (set_sandbox).
import { TO_SERVER } from "@pi2web/bridge";
import type { P2wModule } from "@pi2web/server";
import { sandboxRoutes } from "./controllers/sandbox-routes.ts";
import { SandboxStore } from "./models/sandbox-store.ts";
import { SandboxService } from "./services/sandbox-service.ts";

export function createSandboxModule(): P2wModule {
  return {
    name: "sandbox",
    routes(app, ctx) {
      const sandbox = new SandboxService(new SandboxStore(ctx.config.stateDir), ctx.processes, { home: ctx.config.home, stateDir: ctx.config.stateDir });
      ctx.processes.onStart((proc) => {
        proc.bridge?.handle(TO_SERVER.sandboxFolders, () => sandbox.grantsFor(proc));
      });
      sandboxRoutes(app, sandbox);
    },
  };
}

export const sandboxModule: P2wModule = createSandboxModule();
