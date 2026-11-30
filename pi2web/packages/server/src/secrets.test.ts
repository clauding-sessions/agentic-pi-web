import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { InsecureStateError, loadSecrets, rotateSecrets } from "./secrets.ts";

const fresh = () => join(mkdtempSync(join(tmpdir(), "p2w-state-")), "state");

test("creates private secrets once and reads them back", () => {
  const dir = fresh();
  const first = loadSecrets(dir);
  assert.equal(first.serverKey.length, 32);
  assert.ok(first.accessToken.length >= 43);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, "server.key")).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, "access-token")).mode & 0o777, 0o600);
  const second = loadSecrets(dir);
  assert.ok(second.serverKey.equals(first.serverKey));
  assert.equal(second.accessToken, first.accessToken);
});

test("rotation replaces both secrets", () => {
  const dir = fresh();
  const before = loadSecrets(dir);
  const after = rotateSecrets(dir);
  assert.ok(!after.serverKey.equals(before.serverKey));
  assert.notEqual(after.accessToken, before.accessToken);
});

test("refuses secrets other users can read", () => {
  const dir = fresh();
  loadSecrets(dir);
  chmodSync(join(dir, "access-token"), 0o644);
  assert.throws(() => loadSecrets(dir), InsecureStateError);
});

test("refuses a group-accessible state dir", () => {
  const dir = fresh();
  loadSecrets(dir);
  chmodSync(dir, 0o750);
  assert.throws(() => loadSecrets(dir), InsecureStateError);
});

test("refuses a symlink in place of a secret", () => {
  const dir = fresh();
  loadSecrets(dir);
  const target = join(dir, "..", "elsewhere");
  writeFileSync(target, `${"a".repeat(64)}\n`, { mode: 0o600 });
  rmSync(join(dir, "server.key"));
  symlinkSync(target, join(dir, "server.key"));
  assert.throws(() => loadSecrets(dir), /not a regular file/);
});

test("refuses malformed secrets", () => {
  const dir = fresh();
  loadSecrets(dir);
  writeFileSync(join(dir, "server.key"), "short\n", { mode: 0o600 });
  assert.throws(() => loadSecrets(dir), /malformed/);
});
