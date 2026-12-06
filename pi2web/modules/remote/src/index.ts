// Orchestrator mode (T12.2, PLAN §7): off from the start. Turned on, it opens
// the remote listener on one LAN or WireGuard address, separate from the web
// UI and the public listener; remote PCs join only by invitation.
//   GET    /api/remote                          settings, listener, devices, invitations, candidate addresses
//   PUT    /api/remote/settings                 { enabled, host, port, pairingPort }
//   POST   /api/remote/invitations              { minutes? } → { id, invitation, expiresAt }
//   DELETE /api/remote/invitations/:id          revoke an open invitation
//   POST   /api/remote/invitations/:id/confirm  the verification codes match → { deviceId }
//   POST   /api/remote/invitations/:id/reject
//   POST   /api/remote/devices/:id/revoke       closes its connections at once
//   PUT    /api/remote/devices/:id/models       { mode: own|orchestrator } the PC's LLM credentials (T12.6)
//   GET    /api/remote/audit?limit=
//   …/api/remote/wireguard*                     the tunnel for PCs outside the LAN (wireguard-routes.ts)
//   …/api/remote/scripts/*, …/devices/:id/pi|update  pi and the runner on the PCs (maintenance-routes.ts, T12.7)
//   /api/files/*, /api/git/*, /api/cwd/* …       a remote PC's files and Git (workspace-routes.ts)
//   POST /api/files/*, /api/file-index, /api/worktrees  changing them (workspace-write-routes.ts, T12.4/3)
import type { P2wModule } from "@pi2web/server";
import { maintenanceRoutes } from "./controllers/maintenance-routes.ts";
import { remoteRoutes } from "./controllers/remote-routes.ts";
import { wireguardRoutes } from "./controllers/wireguard-routes.ts";
import { workspaceRoutes } from "./controllers/workspace-routes.ts";
import { workspaceWriteRoutes } from "./controllers/workspace-write-routes.ts";
import { RemoteService, type RemoteModuleOptions } from "./services/remote-service.ts";

export { DEFAULT_PAIRING_PORT, DEFAULT_REMOTE_PORT, DEFAULT_SETTINGS, type RemoteSettings } from "./models/remote-settings.ts";
export type { RemoteModuleOptions };

export function createRemoteModule(options: RemoteModuleOptions = {}): P2wModule {
  let service: RemoteService | undefined;
  return {
    name: "remote",
    routes(app, ctx) {
      const remote = (service = new RemoteService(ctx, options));
      // Files, Git and folders of a remote PC: before the local modules' routes, which get every other path.
      workspaceRoutes(app, remote.workspace, ctx.config.frameAncestors);
      workspaceWriteRoutes(app, remote.workspace, remote.files);
      remoteRoutes(app, remote);
      maintenanceRoutes(app, remote);
      wireguardRoutes(app, remote);
    },
    async start() {
      await service?.apply();
    },
    async close() {
      await service?.close();
    },
  };
}

export const remoteModule = createRemoteModule();
