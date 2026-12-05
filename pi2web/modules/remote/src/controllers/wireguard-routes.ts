// Settings › Remote › WireGuard (T12.6):
//   PUT    /api/remote/wireguard                  { enabled, network, listenPort, endpoint } → the remote view
//   POST   /api/remote/wireguard/peers            { name, publicKey } (the PC's, from `pi2web-runner wireguard key`) → { peer, line }
//   DELETE /api/remote/wireguard/peers/:id
//   GET    /api/remote/wireguard/peers/:id/setup  → { line } for `pi2web-runner wireguard setup`
//   GET    /api/remote/wireguard/config           this machine's wg-quick file (its private key: no-store, attachment)
import { readJson, type App } from "@pi2web/server";
import { PeerBodySchema, PeerIdSchema, WireGuardSettingsSchema } from "../models/schemas.ts";
import type { RemoteService } from "../services/remote-service.ts";
import { idParam } from "./id-param.ts";

export function wireguardRoutes(app: App, remote: RemoteService): void {
  const peerId = (value: string | undefined) => idParam(value, PeerIdSchema);

  app.put("/api/remote/wireguard", async (c) => {
    await remote.saveWireGuard(await readJson(c, WireGuardSettingsSchema));
    return c.json(remote.view());
  });

  app.post("/api/remote/wireguard/peers", async (c) => {
    const { name, publicKey } = await readJson(c, PeerBodySchema);
    return c.json(remote.addPeer(name, publicKey));
  });

  app.delete("/api/remote/wireguard/peers/:id", (c) => {
    remote.removePeer(peerId(c.req.param("id")));
    return c.json({ ok: true });
  });

  app.get("/api/remote/wireguard/peers/:id/setup", (c) => c.json({ line: remote.peerSetup(peerId(c.req.param("id"))) }));

  app.get("/api/remote/wireguard/config", (c) => {
    const text = remote.wireguardFile();
    c.header("Cache-Control", "no-store");
    c.header("Content-Type", "text/plain; charset=utf-8");
    c.header("Content-Disposition", 'attachment; filename="p2w0.conf"');
    return c.body(text);
  });
}
