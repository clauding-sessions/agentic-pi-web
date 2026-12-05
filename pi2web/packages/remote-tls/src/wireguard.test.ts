// WireGuard keys and files: X25519 in WireGuard's format, and wg-quick files
// that no value can add a line or section to.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeWireGuardSetup,
  encodeWireGuardSetup,
  generateWireGuardKeys,
  intToIp,
  parseTunnelNetwork,
  renderWgQuick,
  tunnelHosts,
  wireGuardPublicKey,
  WireGuardKeySchema,
} from "./wireguard.ts";

const hex = (h: string) => Buffer.from(h, "hex").toString("base64");

test("keys are X25519 in WireGuard's base64 form (RFC 7748 test vector)", () => {
  // Alice's key from RFC 7748 §6.1; WireGuard clamps, which does not change her public key.
  const alice = hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
  assert.equal(wireGuardPublicKey(alice), hex("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a"));
  const keys = generateWireGuardKeys();
  assert.ok(WireGuardKeySchema.safeParse(keys.privateKey).success);
  assert.ok(WireGuardKeySchema.safeParse(keys.publicKey).success);
  assert.equal(wireGuardPublicKey(keys.privateKey), keys.publicKey);
  const raw = Buffer.from(keys.privateKey, "base64");
  assert.equal(raw[0]! & 7, 0, "clamped like wg genkey");
  assert.equal(raw[31]! & 192, 64);
  assert.notEqual(generateWireGuardKeys().privateKey, keys.privateKey);
  assert.equal(WireGuardKeySchema.safeParse("x".repeat(44)).success, false);
});

test("the tunnel network is private and its hosts leave out network and broadcast", () => {
  const net = parseTunnelNetwork("10.77.0.9/24")!;
  assert.equal(intToIp(net.base), "10.77.0.0");
  const { first, last } = tunnelHosts(net);
  assert.equal(intToIp(first), "10.77.0.1");
  assert.equal(intToIp(last), "10.77.0.254");
  for (const bad of ["8.8.8.0/24", "10.0.0.0/8", "10.0.0.0/30", "10.0.0.0", "10.0.0.256/24"]) assert.equal(parseTunnelNetwork(bad), undefined, bad);
});

test("a wg-quick file takes only values of the exact shape", () => {
  const { privateKey, publicKey } = generateWireGuardKeys();
  const text = renderWgQuick({
    comment: "Pi2Web orchestrator",
    privateKey,
    address: "10.77.0.1/24",
    listenPort: 51820,
    peers: [{ name: "Build box", publicKey, allowedIps: ["10.77.0.2/32"] }],
  });
  assert.equal(
    text,
    `# Pi2Web orchestrator\n[Interface]\nPrivateKey = ${privateKey}\nAddress = 10.77.0.1/24\nListenPort = 51820\n\n[Peer]\n# Build box\nPublicKey = ${publicKey}\nAllowedIPs = 10.77.0.2/32\n`,
  );
  const base = { comment: "x", privateKey, address: "10.77.0.2/32", peers: [] };
  assert.throws(() => renderWgQuick({ ...base, comment: "x\n[Peer]" }));
  assert.throws(() => renderWgQuick({ ...base, peers: [{ publicKey, allowedIps: ["0.0.0.0/0\nPostUp = rm -rf /"] }] }));
  assert.throws(() => renderWgQuick({ ...base, peers: [{ publicKey, allowedIps: ["10.77.0.1/32"], endpoint: "host:1\nPostUp = x" }] }));
  assert.throws(() => renderWgQuick({ ...base, privateKey: `${privateKey}\nPostUp = x` }));
});

test("the setup line carries no secret and is checked when read", () => {
  const { publicKey } = generateWireGuardKeys();
  const setup = { v: 1 as const, publicKey, endpoint: "home.example.net:51820", address: "10.77.0.2", orchestrator: "10.77.0.1", port: 31416 };
  const line = encodeWireGuardSetup(setup);
  assert.ok(line.startsWith("p2w-wg:"));
  assert.deepEqual(decodeWireGuardSetup(` ${line}\n`), setup);
  assert.deepEqual(decodeWireGuardSetup(encodeWireGuardSetup({ ...setup, endpoint: "[fd00::1]:51820" }))?.endpoint, "[fd00::1]:51820");
  const forged = (value: object) => `p2w-wg:${Buffer.from(JSON.stringify({ ...setup, ...value })).toString("base64url")}`;
  for (const bad of [{ endpoint: "a b:1" }, { endpoint: "host" }, { endpoint: "host:70000" }, { address: "8.8.8.8" }, { privateKey: "x" }, { v: 2 }]) {
    assert.equal(decodeWireGuardSetup(forged(bad)), undefined, JSON.stringify(bad));
  }
  assert.equal(decodeWireGuardSetup("p2w-wg:%%%"), undefined);
  assert.equal(decodeWireGuardSetup("p2w:abc"), undefined);
});
