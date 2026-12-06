import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_PI_VERSION } from "@pi2web/shared/pi-version";
import { importPiSdk } from "./pi-sdk.ts";

test("pi's SDK is used only from the minimum pi on", async () => {
  const sdk = { VERSION: MIN_PI_VERSION, marker: 1 };
  assert.equal(await importPiSdk<typeof sdk>(async () => sdk), sdk);
  assert.equal((await importPiSdk<{ VERSION: string }>(async () => ({ VERSION: "9.0.0" }))).VERSION, "9.0.0");
  await assert.rejects(importPiSdk(async () => ({ VERSION: "1.7.9" })), /older than/);
  await assert.rejects(importPiSdk(async () => ({})), /older than/);
});
