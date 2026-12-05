// WireGuard on the remote PC: its key is made here and stays (0600), and the
// orchestrator's setup line becomes the wg-quick file with this key.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { encodeWireGuardSetup, generateWireGuardKeys, wireGuardPublicKey } from "@pi2web/remote-tls";
import { main } from "./cli.ts";
import { WireGuardSetupError, wireguardPublicKey, wireguardSetup } from "./wireguard.ts";

const folder = (t: { after(fn: () => void): void }) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-wg-runner-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("the PC's key is made once, here, readable only by its user", (t) => {
  const dir = folder(t);
  const first = wireguardPublicKey(dir);
  assert.equal(first.created, true);
  const again = wireguardPublicKey(dir);
  assert.deepEqual(again, { publicKey: first.publicKey, created: false });
  const file = join(dir, "wireguard.key");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(wireGuardPublicKey(readFileSync(file, "utf8").trim()), first.publicKey);
});

test("the setup line becomes this PC's wg-quick file with its own private key", (t) => {
  const dir = folder(t);
  const orchestrator = generateWireGuardKeys();
  const line = encodeWireGuardSetup({ v: 1, publicKey: orchestrator.publicKey, endpoint: "home.example.net:51820", address: "10.77.0.2", orchestrator: "10.77.0.1", port: 31416 });
  const result = wireguardSetup(dir, line);
  assert.equal(result.paired, false);
  const privateKey = readFileSync(join(dir, "wireguard.key"), "utf8").trim();
  assert.equal(result.publicKey, wireGuardPublicKey(privateKey));
  assert.equal(statSync(result.file).mode & 0o777, 0o600);
  assert.equal(
    readFileSync(result.file, "utf8"),
    [
      "# Pi2Web runner: tunnel to the orchestrator",
      "[Interface]",
      `PrivateKey = ${privateKey}`,
      "Address = 10.77.0.2/32",
      "",
      "[Peer]",
      "# Pi2Web orchestrator",
      `PublicKey = ${orchestrator.publicKey}`,
      "AllowedIPs = 10.77.0.1/32",
      "Endpoint = home.example.net:51820",
      "PersistentKeepalive = 25",
      "",
    ].join("\n"),
  );
  assert.throws(() => wireguardSetup(dir, "p2w-wg:nonsense"), WireGuardSetupError);
  const own = encodeWireGuardSetup({ v: 1, publicKey: result.publicKey, endpoint: "a:1", address: "10.77.0.2", orchestrator: "10.77.0.1", port: 1 });
  assert.throws(() => wireguardSetup(dir, own), /own key/);
});

test("pi2web-runner wireguard key prints the public key only", async (t) => {
  const dir = folder(t);
  const before = process.env.P2W_RUNNER_DIR;
  process.env.P2W_RUNNER_DIR = dir;
  const out: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string) => (out.push(String(chunk)), true)) as typeof process.stdout.write;
  try {
    await main(["wireguard", "key"]);
  } finally {
    process.stdout.write = write;
    if (before === undefined) delete process.env.P2W_RUNNER_DIR;
    else process.env.P2W_RUNNER_DIR = before;
  }
  const privateKey = readFileSync(join(dir, "wireguard.key"), "utf8").trim();
  assert.ok(out.join("").startsWith(wireGuardPublicKey(privateKey)));
  assert.ok(!out.join("").includes(privateKey));
});
