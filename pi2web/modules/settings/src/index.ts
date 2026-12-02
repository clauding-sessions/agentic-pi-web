import type { P2wModule } from "@pi2web/server";
import { cwdChecker } from "./cwd.ts";
import { modelRoutes } from "./model-routes.ts";
import { modelsConfigRoutes, type ModelsConfigOptions } from "./models-config-routes.ts";
import { projectTrustRoutes } from "./project-trust.ts";
import { skillRoutes } from "./skill-routes.ts";
import { runSkillsCli, type RunSkillsCli } from "./skills-cli.ts";

export interface SettingsModuleOptions extends ModelsConfigOptions {
  /** The skills CLI; tests answer it. */
  runSkillsCli?: RunSkillsCli;
}

export function createSettingsModule(options: SettingsModuleOptions = {}): P2wModule {
  return {
    name: "settings",
    routes(app, ctx) {
      projectTrustRoutes(app, ctx);
      const cwds = cwdChecker(ctx);
      modelRoutes(app, ctx, cwds);
      modelsConfigRoutes(app, ctx, options);
      skillRoutes(app, ctx, cwds, { runCli: options.runSkillsCli ?? runSkillsCli, fetch: options.fetch ?? fetch });
    },
  };
}

export const settingsModule: P2wModule = createSettingsModule();
