import type { P2wModule } from "@pi2web/server";
import { authRoutes } from "./auth/routes.ts";
import { cwdChecker } from "./cwd.ts";
import { generalRoutes } from "./general-routes.ts";
import { modelRoutes } from "./model-routes.ts";
import { mcpConnectRoutes } from "./mcp/connect-routes.ts";
import { mcpRoutes } from "./mcp/routes.ts";
import { modelsConfigRoutes, type ModelsConfigOptions } from "./models-config-routes.ts";
import { pluginRoutes } from "./plugin-routes.ts";
import type { RunCommand } from "./plugin-updates.ts";
import { projectTrustRoutes } from "./project-trust.ts";
import { skillRoutes } from "./skill-routes.ts";
import { runSkillsCli, type RunSkillsCli } from "./skills-cli.ts";

export interface SettingsModuleOptions extends ModelsConfigOptions {
  /** The skills CLI; tests answer it. */
  runSkillsCli?: RunSkillsCli;
  /** The plugin update check's npm command; tests answer it. */
  runPluginCommand?: RunCommand;
}

export function createSettingsModule(options: SettingsModuleOptions = {}): P2wModule {
  return {
    name: "settings",
    routes(app, ctx) {
      projectTrustRoutes(app, ctx);
      const cwds = cwdChecker(ctx);
      modelRoutes(app, ctx, cwds);
      modelsConfigRoutes(app, ctx, options);
      authRoutes(app, ctx, options.fetch ? { fetch: options.fetch } : {});
      skillRoutes(app, ctx, cwds, { runCli: options.runSkillsCli ?? runSkillsCli, fetch: options.fetch ?? fetch });
      generalRoutes(app, ctx);
      mcpRoutes(app, ctx, cwds);
      mcpConnectRoutes(app, ctx, cwds);
      pluginRoutes(app, ctx, cwds, options.runPluginCommand ? { runCommand: options.runPluginCommand } : {});
    },
  };
}

export const settingsModule: P2wModule = createSettingsModule();
