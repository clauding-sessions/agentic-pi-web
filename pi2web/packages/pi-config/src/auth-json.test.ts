// pi's auth.json as Pi2Web writes it (taken over from Pi Web's
// lib/provider-credential-store.test.mjs): one provider's entry, under pi's
// lock on the resolved file, never over a file pi could not read.
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AuthJsonError, readCredentialTypes, removeCredentialIfType, storeCredential } from "./index.ts";

function agentDir(t: { after(fn: () => void): void }, content?: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "p2w-auth-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (content !== undefined) writeFileSync(join(dir, "auth.json"), typeof content === "string" ? content : JSON.stringify(content), { mode: 0o600 });
  return dir;
}
const read = (dir: string) => JSON.parse(readFileSync(join(dir, "auth.json"), "utf8")) as Record<string, unknown>;

test("removes only the expected credential type and keeps other providers", async (t) => {
  const dir = agentDir(t, { anthropic: { type: "api_key", key: "secret" }, openai: { type: "api_key", key: "other" } });
  assert.deepEqual(await removeCredentialIfType(dir, "anthropic", "oauth"), { status: "type_mismatch", storedType: "api_key" });
  assert.deepEqual(await removeCredentialIfType(dir, "anthropic", "api_key"), { status: "removed" });
  assert.deepEqual(read(dir), { openai: { type: "api_key", key: "other" } });
  assert.deepEqual(await removeCredentialIfType(dir, "anthropic", "api_key"), { status: "not_found" });
});

test("stores a credential, replacing the provider's own and keeping the others", async (t) => {
  const dir = agentDir(t, { anthropic: { type: "oauth", access: "old", refresh: "r", expires: 1 }, openai: { type: "api_key", key: "other" } });
  await storeCredential(dir, "anthropic", { type: "api_key", key: "replacement" });
  assert.deepEqual(read(dir), { anthropic: { type: "api_key", key: "replacement" }, openai: { type: "api_key", key: "other" } });
});

test("a new auth.json is created 0600; an existing file keeps the mode it has", async (t) => {
  const dir = agentDir(t);
  await storeCredential(dir, "deepseek", { type: "api_key", key: "k" });
  assert.equal(statSync(join(dir, "auth.json")).mode & 0o777, 0o600);
  const other = agentDir(t, {});
  const { chmodSync } = await import("node:fs");
  chmodSync(join(other, "auth.json"), 0o640);
  await storeCredential(other, "deepseek", { type: "api_key", key: "k" });
  assert.equal(statSync(join(other, "auth.json")).mode & 0o777, 0o640, "written in place, as pi does");
});

test("a removal waits for pi's lock and then sees what pi wrote meanwhile", async (t) => {
  const dir = agentDir(t, { anthropic: { type: "api_key", key: "old" } });
  const lock = join(dir, "auth.json.lock");
  mkdirSync(lock);
  const removal = removeCredentialIfType(dir, "anthropic", "api_key");
  writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "new", refresh: "r", expires: Date.now() + 60_000 } }));
  await rm(lock, { recursive: true });
  assert.deepEqual(await removal, { status: "type_mismatch", storedType: "oauth" });
  assert.equal((read(dir).anthropic as { access: string }).access, "new");
});

test("a byte-order mark or an empty file reads as pi reads it", async (t) => {
  const bom = agentDir(t, `\uFEFF${JSON.stringify({ openai: { type: "api_key", key: "kept" } })}`);
  await storeCredential(bom, "anthropic", { type: "api_key", key: "new" });
  assert.deepEqual(read(bom), { openai: { type: "api_key", key: "kept" }, anthropic: { type: "api_key", key: "new" } });
  const empty = agentDir(t, "");
  assert.deepEqual(await removeCredentialIfType(empty, "anthropic", "oauth"), { status: "not_found" });
  await storeCredential(empty, "anthropic", { type: "api_key", key: "new" });
  assert.deepEqual(read(empty), { anthropic: { type: "api_key", key: "new" } });
});

test("a file pi could not read, a credential pi would refuse, or a reserved name is never written", async (t) => {
  const broken = agentDir(t, "{ not json");
  await assert.rejects(storeCredential(broken, "deepseek", { type: "api_key", key: "k" }), AuthJsonError);
  assert.equal(readFileSync(join(broken, "auth.json"), "utf8"), "{ not json");
  const list = agentDir(t, "[]");
  await assert.rejects(removeCredentialIfType(list, "deepseek", "api_key"), AuthJsonError);

  const dir = agentDir(t, {});
  await assert.rejects(storeCredential(dir, "x", { type: "oauth", access: "a", refresh: "r", expires: Number.NaN }), AuthJsonError);
  await assert.rejects(storeCredential(dir, "x", { type: "api_key", env: { A: 1 } } as never), AuthJsonError);
  for (const id of ["__proto__", "constructor", "", "-x", "a/b"]) {
    await assert.rejects(storeCredential(dir, id, { type: "api_key", key: "k" }), AuthJsonError, id);
  }
  assert.deepEqual(read(dir), {});
});

test("a linked auth.json stays a link; the target gets the change, locked at the target", async (t) => {
  const dir = agentDir(t);
  const real = join(dir, "real-auth.json");
  writeFileSync(real, JSON.stringify({ a: { type: "api_key", key: "1" } }));
  symlinkSync(real, join(dir, "auth.json"));
  mkdirSync(`${real}.lock`);
  const write = storeCredential(dir, "b", { type: "api_key", key: "2" });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(JSON.parse(readFileSync(real, "utf8")).b, undefined, "waits for the lock on the resolved file");
  await rm(`${real}.lock`, { recursive: true });
  await write;
  assert.ok(lstatSync(join(dir, "auth.json")).isSymbolicLink());
  assert.deepEqual(JSON.parse(readFileSync(real, "utf8")), { a: { type: "api_key", key: "1" }, b: { type: "api_key", key: "2" } });
});

test("credential types are read without values; a damaged file reads as none", async (t) => {
  const dir = agentDir(t, { a: { type: "api_key", key: "secret" }, b: { type: "oauth", access: "x", refresh: "y", expires: 1 }, c: { type: "other" } });
  assert.deepEqual([...(await readCredentialTypes(dir))], [["a", "api_key"], ["b", "oauth"]]);
  assert.equal((await readCredentialTypes(agentDir(t, "nope"))).size, 0);
  assert.equal((await readCredentialTypes(agentDir(t))).size, 0);
});
