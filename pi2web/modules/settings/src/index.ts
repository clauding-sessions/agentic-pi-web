import type { P2wModule, ServerContext } from "@pi2web/server";
import { authRoutes } from "./controllers/auth-routes.ts";
import { cwdChecker } from "./services/cwd.ts";
import { generalRoutes } from "./controllers/general-routes.ts";
import { modelRoutes } from "./controllers/model-routes.ts";
import { mcpConnectRoutes } from "./controllers/mcp-connect-routes.ts";
import { mcpRoutes } from "./controllers/mcp-routes.ts";
import { McpConnections } from "./services/mcp/mcp-connections.ts";
import { McpSettings } from "./services/mcp/mcp-settings.ts";
import { modelsConfigRoutes } from "./controllers/models-config-routes.ts";
import { ModelsConfigService, type ModelsConfigOptions } from "./services/models-config-service.ts";
import { pluginRoutes } from "./controllers/plugin-routes.ts";
import type { RunCommand } from "./services/plugin-updates.ts";
import { projectTrustRoutes } from "./controllers/project-trust-routes.ts";
import { GeneralSettings } from "./services/general-settings.ts";
import { ModelSettingsService } from "./services/model-settings-service.ts";
import { PluginsService } from "./services/plugins-service.ts";
import { ProjectTrust } from "./services/project-trust.ts";
import { SkillsService } from "./services/skills-service.ts";
import { ProviderAccounts } from "./services/auth/provider-accounts.ts";
import { skillRoutes } from "./controllers/skill-routes.ts";
import { runSkillsCli, type RunSkillsCli } from "./services/skills-cli.ts";

export interface SettingsModuleOptions extends ModelsConfigOptions {
  /** The skills CLI; tests answer it. */
  runSkillsCli?: RunSkillsCli;
  /** The plugin update check's npm command; tests answer it. */
  runPluginCommand?: RunCommand;
  /** Settings › Plugins changed a package (the workflow plugins load again, T9.5/4). */
  packagesChanged?(ctx: ServerContext): void;
}

export function createSettingsModule(options: SettingsModuleOptions = {}): P2wModule {
  return {
    name: "settings",
    routes(app, ctx) {
      const cwds = cwdChecker(ctx);
      projectTrustRoutes(app, new ProjectTrust(ctx, cwds));
      modelRoutes(app, new ModelSettingsService(ctx), cwds);
      modelsConfigRoutes(app, new ModelsConfigService(ctx, options));
      skillRoutes(app, new SkillsService(ctx, { runCli: options.runSkillsCli ?? runSkillsCli, fetch: options.fetch ?? fetch }), cwds);
      generalRoutes(app, new GeneralSettings(ctx.config.piAgentDir));
      authRoutes(app, new ProviderAccounts(ctx));
      mcpRoutes(app, new McpSettings(ctx, cwds));
      mcpConnectRoutes(app, new McpConnections(ctx, cwds));
      const { runPluginCommand, packagesChanged } = options;
      const plugins = new PluginsService(ctx, { ...(runPluginCommand ? { runCommand: runPluginCommand } : {}), ...(packagesChanged ? { onChanged: () => packagesChanged(ctx) } : {}) });
      pluginRoutes(app, plugins, cwds);
    },
  };
}

export const settingsModule: P2wModule = createSettingsModule();
