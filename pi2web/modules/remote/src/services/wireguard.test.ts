/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// Settings › Remote › WireGuard over HTTP: the orchestrator's key is made on
// first use and only its public key is shown; a PC's public key becomes a
// peer with the next tunnel address and a setup line without a secret; the
// orchestrator's own wg-quick file is a download; the listener waits for the
// tunnel address until the tunnel is up.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeWireGuardSetup, generateWireGuardKeys, wireGuardPublicKey } from "@pi2web/remote-tls";
import { fakePiTestApp } from "@pi2web/server/testing";
import { createRemoteModule } from "../index.ts";

function setup(t: { after(fn: () => unknown): void }) {
  const root = mkdtempSync(join(tmpdir(), "p2w-wg-module-"));
  const module = createRemoteModule();
  const app = fakePiTestApp([module], { P2W_STATE_DIR: join(root, "state"), P2W_PUBLIC_PORT: "off", P2W_PORT: "31415" });
  t.after(async () => {
    await module.close?.();
    await app.processes.closeAll();
    rmSync(root, { recursive: true, force: true });
  });
  return app;
}

const json = async (response: Response | Promise<Response>) => (await response).json() as Promise<any>;
const wg = { enabled: true, network: "10.77.0.0/24", listenPort: 51820, endpoint: "home.example.net:51820" };

test("WireGuard: keys, peers, setup lines and the orchestrator's file", async (t) => {
  const { call } = setup(t);
  assert.equal((await call("/api/remote/wireguard", wg, "PUT")).status, 409, "orchestrator mode first");
  await json(call("/api/remote/settings", { enabled: true, host: "127.0.0.1", port: 0, pairingPort: 0 }, "PUT"));

  for (const [body, message] of [
    [{ ...wg, network: "8.8.8.0/24" }, /private IPv4 network/],
    [{ ...wg, network: "10.0.0.0/8" }, /private IPv4 network/],
    [{ ...wg, endpoint: "" }, /endpoint/],
    [{ ...wg, endpoint: "host:1\nPostUp = x" }, /endpoint/],
  ] as const) {
    const response = await call("/api/remote/wireguard", body, "PUT");
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.match((await response.json() as any).error, message);
  }
  const view = await json(call("/api/remote/wireguard", wg, "PUT"));
  assert.equal(view.wireguard.address, "10.77.0.1");
  assert.match(view.wireguard.publicKey, /^[A-Za-z0-9+/]{43}=$/);
  // 10.77.0.1 is on no interface here: the listener runs on its LAN address and waits for the tunnel.
  assert.equal(view.wireguard.listening, false);
  assert.ok(view.listening);
  assert.ok(!JSON.stringify(view).includes("privateKey"));

  const pc = generateWireGuardKeys();
  const added = await json(call("/api/remote/wireguard/peers", { name: "Far box", publicKey: pc.publicKey }));
  assert.equal(added.peer.address, "10.77.0.2");
  const line = decodeWireGuardSetup(added.line)!;
  assert.deepEqual(line, { v: 1, publicKey: view.wireguard.publicKey, endpoint: "home.example.net:51820", address: "10.77.0.2", orchestrator: "10.77.0.1", port: view.listening.port });
  assert.equal((await call("/api/remote/wireguard/peers", { name: "Again", publicKey: pc.publicKey })).status, 409);
  assert.equal((await call("/api/remote/wireguard/peers", { name: "Bad", publicKey: "not a key" })).status, 400);
  assert.equal((await call("/api/remote/wireguard/peers", { name: "Self", publicKey: view.wireguard.publicKey })).status, 400);
  const second = await json(call("/api/remote/wireguard/peers", { name: "Other box", publicKey: generateWireGuardKeys().publicKey }));
  assert.equal(second.peer.address, "10.77.0.3");
  assert.deepEqual(await json(call(`/api/remote/wireguard/peers/${added.peer.id}/setup`)), { line: added.line });

  const config = await call("/api/remote/wireguard/config");
  assert.equal(config.headers.get("cache-control"), "no-store");
  assert.match(config.headers.get("content-disposition") ?? "", /attachment/);
  const text = await config.text();
  const privateKey = /PrivateKey = (\S+)/.exec(text)?.[1] ?? "";
  assert.equal(wireGuardPublicKey(privateKey), view.wireguard.publicKey);
  assert.ok(text.includes("Address = 10.77.0.1/24\nListenPort = 51820"));
  assert.ok(text.includes(`# Far box\nPublicKey = ${pc.publicKey}\nAllowedIPs = 10.77.0.2/32`));

  // The network stays while peers use it; the key stays across off and on.
  assert.equal((await call("/api/remote/wireguard", { ...wg, network: "10.88.0.0/24" }, "PUT")).status, 409);
  assert.equal((await call(`/api/remote/wireguard/peers/${second.peer.id}`, undefined, "DELETE")).status, 200);
  assert.equal((await call(`/api/remote/wireguard/peers/${second.peer.id}`, undefined, "DELETE")).status, 404);
  const off = await json(call("/api/remote/wireguard", { ...wg, enabled: false }, "PUT"));
  assert.equal(off.wireguard.address, null);
  assert.equal((await call("/api/remote/wireguard/config")).status, 409);
  const on = await json(call("/api/remote/wireguard", wg, "PUT"));
  assert.equal(on.wireguard.publicKey, view.wireguard.publicKey);
  const audit = (await json(call("/api/remote/audit"))).entries.map((e: any) => e.event);
  for (const event of ["wireguard.changed", "wireguard.peer_added", "wireguard.peer_removed", "wireguard.config_downloaded"]) assert.ok(audit.includes(event), event);
  assert.ok(!JSON.stringify(audit).includes(privateKey));
});
