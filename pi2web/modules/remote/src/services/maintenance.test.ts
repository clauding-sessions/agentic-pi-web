import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ServiceError } from "@pi2web/server";
import type { RemoteConnections } from "./connections.ts";
import { RemoteMaintenance } from "./maintenance.ts";
import { TransferOffers } from "./transfers.ts";

const dir = mkdtempSync(join(tmpdir(), "p2w-maint-unit-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const archive = { bytes: Buffer.from("archive"), sha256: "a".repeat(64), version: "1.0.0+abcdef01" };

function maintenance(options: { online?: boolean; minor?: number; pi?: string; digests?: string[] } = {}) {
  const connections = { online: () => options.online ?? true, control: () => ({ minor: options.minor ?? 4 }) } as unknown as RemoteConnections;
  return new RemoteMaintenance({
    dir,
    connections,
    offers: new TransferOffers(),
    piVersion: () => options.pi,
    piDigest: async (version) => {
      options.digests?.push(version);
      return "b".repeat(64);
    },
    audit: () => undefined,
    archive: () => archive,
  });
}

test("the scripts name this orchestrator's runner and pi; pi's checksum is fetched once per version", async () => {
  const digests: string[] = [];
  const m = maintenance({ pi: "1.7.0", digests });
  assert.deepEqual(m.view(), { runner: "1.0.0+abcdef01", pi: "1.7.0" });
  const pi = await m.script("update-pi.sh");
  assert.ok(pi.bytes.includes(`PI_VERSION='1.7.0'\nPI_SHA256='${"b".repeat(64)}'`));
  await m.script("update-pi.sh");
  // Another process (a restart) reads it from the file.
  await maintenance({ pi: "1.7.0", digests }).script("update-pi.sh");
  assert.deepEqual(digests, ["1.7.0"]);
  const runner = await m.script("update-runner.sh");
  assert.equal(runner.version, "1.0.0+abcdef01");
  await assert.rejects(maintenance().script("update-pi.sh"), (error: ServiceError) => error.kind === "conflict" && /pi is not installed/.test(error.message));
});

test("orders need a connected PC whose runner knows maintenance", async () => {
  await assert.rejects(maintenance({ online: false }).pi("d1", "list", undefined), (error: ServiceError) => error.kind === "conflict" && /not connected/.test(error.message));
  await assert.rejects(maintenance({ minor: 3 }).update("d1", "runner"), (error: ServiceError) => error.kind === "conflict" && /update-runner.sh/.test(error.message));
});
