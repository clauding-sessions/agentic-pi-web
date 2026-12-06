// Settings › Remote: orchestrator mode, invitations and devices.
//   GET    /api/remote                          settings, listener, devices, invitations, candidate addresses
//   PUT    /api/remote/settings                 { enabled, host, port, pairingPort }
//   POST   /api/remote/invitations              { minutes? } → { id, invitation, expiresAt }
//   DELETE /api/remote/invitations/:id          revoke an open invitation
//   POST   /api/remote/invitations/:id/confirm  the verification codes match → { deviceId }
//   POST   /api/remote/invitations/:id/reject
//   POST   /api/remote/devices/:id/revoke       closes its connections at once
//   PUT    /api/remote/devices/:id/models       { mode: own|orchestrator } the PC's LLM credentials (T12.6)
//   GET    /api/remote/audit?limit=
import { readJson, readQuery, type App } from "@pi2web/server";
import { AuditQuery, InvitationBody, ModelBudgetBody, ModelModeBody } from "../models/schemas.ts";
import { RemoteSettingsSchema } from "../models/remote-settings.ts";
import type { RemoteService } from "../services/remote-service.ts";
import { idParam } from "./id-param.ts";

export function remoteRoutes(app: App, remote: RemoteService): void {
  app.get("/api/remote", (c) => c.json(remote.view()));

  app.put("/api/remote/settings", async (c) => {
    await remote.save(await readJson(c, RemoteSettingsSchema));
    return c.json(remote.view());
  });

  app.post("/api/remote/invitations", async (c) => {
    const { minutes } = await readJson(c, InvitationBody);
    return c.json(await remote.invite(minutes ?? 10));
  });

  app.delete("/api/remote/invitations/:id", (c) => {
    remote.revokeInvitation(idParam(c.req.param("id")));
    return c.json({ ok: true });
  });

  app.post("/api/remote/invitations/:id/confirm", (c) => c.json({ deviceId: remote.confirmPairing(idParam(c.req.param("id"))) }));

  app.post("/api/remote/invitations/:id/reject", (c) => {
    remote.rejectPairing(idParam(c.req.param("id")));
    return c.json({ ok: true });
  });

  app.post("/api/remote/devices/:id/revoke", (c) => {
    remote.revokeDevice(idParam(c.req.param("id")));
    return c.json({ ok: true });
  });

  app.put("/api/remote/devices/:id/models", async (c) => {
    const id = idParam(c.req.param("id"));
    const { mode } = await readJson(c, ModelModeBody);
    remote.setModelMode(id, mode);
    return c.json(remote.view());
  });

  app.put("/api/remote/devices/:id/budget", async (c) => {
    const id = idParam(c.req.param("id"));
    const { budget } = await readJson(c, ModelBudgetBody);
    remote.setModelBudget(id, budget);
    return c.json(remote.view());
  });

  app.get("/api/remote/audit", (c) => c.json({ entries: remote.auditEntries(readQuery(c, AuditQuery).limit) }));
}
