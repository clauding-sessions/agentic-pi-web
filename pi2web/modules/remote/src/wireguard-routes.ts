// Settings › Remote › WireGuard (T12.6):
//   PUT    /api/remote/wireguard                  { enabled, network, listenPort, endpoint } → the remote view
//   POST   /api/remote/wireguard/peers            { name, publicKey } (the PC's, from `pi2web-runner wireguard key`) → { peer, line }
//   DELETE /api/remote/wireguard/peers/:id
//   GET    /api/remote/wireguard/peers/:id/setup  → { line } for `pi2web-runner wireguard setup`
//   GET    /api/remote/wireguard/config           this machine's wg-quick file (its private key: no-store, attachment)
import type { AuditLog } from "@pi2web/remote-tls";
import { fail, readJson, type App } from "@pi2web/server";
import { z } from "zod";
import { PeerBodySchema, WireGuardSettingsSchema, type WireGuardConfig } from "./wireguard.ts";

export interface WireGuardRouteDeps {
  wireguard: WireGuardConfig;
  /** The audit log once orchestrator mode was on; WireGuard needs it on first. */
  audit(): AuditLog | undefined;
  /** The remote listener's port, where a PC connects over the tunnel. */
  remotePort(): number;
  /** The listener binds the tunnel address too, or no more; its other connections stay. */
  apply(): Promise<void>;
  view(): unknown;
}

const PeerId = z.string().regex(/^wg-[a-z0-9]{1,16}$/);

export function wireguardRoutes(app: App, deps: WireGuardRouteDeps): void {
  const audit = () => deps.audit() ?? fail(409, "Turn on orchestrator mode first.");
  const peerId = (value: string | undefined) => {
    const parsed = PeerId.safeParse(value);
    if (!parsed.success) fail(400, "Invalid id.");
    return parsed.data;
  };

  app.put("/api/remote/wireguard", async (c) => {
    const log = audit();
    const settings = await readJson(c, WireGuardSettingsSchema);
    deps.wireguard.save(settings);
    log.record("wireguard.changed", { enabled: settings.enabled, network: settings.network, listenPort: settings.listenPort });
    await deps.apply();
    return c.json(deps.view());
  });
  app.post("/api/remote/wireguard/peers", async (c) => {
    const log = audit();
    const { name, publicKey } = await readJson(c, PeerBodySchema);
    const peer = deps.wireguard.addPeer(name, publicKey);
    log.record("wireguard.peer_added", { peer: peer.id, name, address: peer.address });
    return c.json({ peer, line: deps.wireguard.setupLine(peer.id, deps.remotePort()) });
  });
  app.delete("/api/remote/wireguard/peers/:id", (c) => {
    const log = audit();
    const id = peerId(c.req.param("id"));
    if (!deps.wireguard.removePeer(id)) fail(404, "No WireGuard peer with this id.");
    log.record("wireguard.peer_removed", { peer: id });
    return c.json({ ok: true });
  });
  app.get("/api/remote/wireguard/peers/:id/setup", (c) => c.json({ line: deps.wireguard.setupLine(peerId(c.req.param("id")), deps.remotePort()) }));
  app.get("/api/remote/wireguard/config", (c) => {
    const text = deps.wireguard.orchestratorFile();
    audit().record("wireguard.config_downloaded");
    c.header("Cache-Control", "no-store");
    c.header("Content-Type", "text/plain; charset=utf-8");
    c.header("Content-Disposition", 'attachment; filename="p2w0.conf"');
    return c.body(text);
  });
}
