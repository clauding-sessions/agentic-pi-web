import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkPi, compareVersions, parseVersion, resolvePiPath } from "./pi-binary.ts";

function fakePi(dir: string, output: string, name = "pi"): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\necho '${output}'\n`);
  chmodSync(path, 0o755);
  return path;
}

test("parses and compares versions", () => {
  assert.equal(parseVersion("1.7.0\n"), "1.7.0");
  assert.equal(parseVersion("pi v2.10.3-beta.1"), "2.10.3");
  assert.equal(parseVersion("no version"), undefined);
  assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
  assert.equal(compareVersions("1.7.0", "1.7.0"), 0);
  assert.equal(compareVersions("0.99.0", "1.0.0"), -1);
});

test("finds pi on PATH and accepts a current version", async () => {
  const root = mkdtempSync(join(tmpdir(), "p2w-bin-"));
  const path = fakePi(join(root, "bin"), "1.7.0");
  const result = await checkPi({ PATH: `/nonexistent:${join(root, "bin")}` });
  assert.deepEqual(result, { ok: true, path, version: "1.7.0" });
});

test("reports a missing pi with install instructions", async () => {
  const result = await checkPi({ PATH: "/nonexistent" });
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "missing");
  assert.match(!result.ok ? result.message : "", /P2W_PI_BIN/);
});

test("reports a pi that is too old", async () => {
  const root = mkdtempSync(join(tmpdir(), "p2w-bin-"));
  fakePi(join(root, "bin"), "1.6.9");
  const result = await checkPi({ PATH: join(root, "bin") });
  assert.equal(!result.ok && result.reason, "too-old");
  assert.match(!result.ok ? result.message : "", /pi update/);
});

test("reports a pi that prints no version", async () => {
  const root = mkdtempSync(join(tmpdir(), "p2w-bin-"));
  fakePi(join(root, "bin"), "hello");
  assert.equal(((await checkPi({ PATH: join(root, "bin") })) as { reason?: string }).reason, "unusable");
});

test("P2W_PI_BIN must be an absolute executable path or a command name", () => {
  const root = mkdtempSync(join(tmpdir(), "p2w-bin-"));
  const custom = fakePi(join(root, "opt"), "1.7.0", "my-pi");
  assert.equal(resolvePiPath({ P2W_PI_BIN: custom }), custom);
  assert.equal(resolvePiPath({ P2W_PI_BIN: "my-pi", PATH: join(root, "opt") }), custom);
  assert.equal(resolvePiPath({ P2W_PI_BIN: "./opt/my-pi" }), undefined);
  assert.equal(resolvePiPath({ P2W_PI_BIN: join(root, "opt") }), undefined);
});

test("never searches relative PATH entries", () => {
  const root = mkdtempSync(join(tmpdir(), "p2w-bin-"));
  fakePi(join(root, "rel"), "1.7.0");
  const previous = process.cwd();
  process.chdir(root);
  try {
    assert.equal(resolvePiPath({ PATH: "rel::." }), undefined);
  } finally {
    process.chdir(previous);
  }
});
