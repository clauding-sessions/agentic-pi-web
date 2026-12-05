// Tool permissions (T7.4, PLAN §8 E34): Settings › Permissions' rules, and
// the answer to every pi's bridge before each tool call.
import { TO_SERVER } from "@pi2web/bridge";
import { PermissionStore } from "@pi2web/permissions";
import type { P2wModule } from "@pi2web/server";
import { permissionRoutes } from "./controllers/permission-routes.ts";
import { PermissionGate } from "./services/permission-gate.ts";
import { PermissionSettingsService } from "./services/permission-settings.ts";

export function createPermissionsModule(): P2wModule {
  return {
    name: "permissions",
    routes(app, ctx) {
      const store = new PermissionStore(ctx.config.stateDir);
      permissionRoutes(app, new PermissionSettingsService(store));
      const gate = new PermissionGate(store, ctx.processes, ctx.config.home);
      ctx.processes.onStart((proc) => {
        proc.bridge?.handle(TO_SERVER.permissionCheck, (params) => gate.check(proc, params));
        proc.bridge?.handle(TO_SERVER.permissionSettled, (params) => gate.settled(proc, params));
        proc.client.onUiRequest((request) => gate.dialogOpened(proc, request));
      });
    },
  };
}

export const permissionsModule: P2wModule = createPermissionsModule();
