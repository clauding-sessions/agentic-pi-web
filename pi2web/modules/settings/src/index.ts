import type { P2wModule } from "@pi2web/server";
import { cwdChecker } from "./cwd.ts";
import { modelRoutes } from "./model-routes.ts";
import { modelsConfigRoutes, type ModelsConfigOptions } from "./models-config-routes.ts";
import { projectTrustRoutes } from "./project-trust.ts";

export type SettingsModuleOptions = ModelsConfigOptions;

export function createSettingsModule(options: SettingsModuleOptions = {}): P2wModule {
  return {
    name: "settings",
    routes(app, ctx) {
      projectTrustRoutes(app, ctx);
      modelRoutes(app, ctx, cwdChecker(ctx));
      modelsConfigRoutes(app, ctx, options);
    },
  };
}

export const settingsModule: P2wModule = createSettingsModule();
