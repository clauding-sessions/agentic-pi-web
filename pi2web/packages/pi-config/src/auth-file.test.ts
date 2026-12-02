// auth.json as pi writes it (ported from Pi Web's provider-credential-store
// tests): only the entry that changed, under pi's lock on the real path.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, rmdir, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readCredentialTypes, removeCredentialIfType, storeCredential } from "./auth-file.ts";

async function withAgentDir(content: unknown, run: (dir: string, authPath: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "p2w-auth-"));
  const authPath = join(dir, "auth.json");
  if (content !== undefined) await writeFile(authPath, typeof content === "string" ? content : JSON.stringify(content, null, 2), { mode: 0o600 });
  try {
    await run(dir, authPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const read = async (path: string) => JSON.parse(await readFile(path, "utf8")) as Record<string, Record<string, unknown>>;

test("removes only the expected credential type and keeps the other providers", async () => {
  await withAgentDir({ anthropic: { type: "api_key", key: "secret" }, openai: { type: "api_key", key: "other" } }, async (dir, authPath) => {
    assert.deepEqual(await removeCredentialIfType(dir, "anthropic", "api_key"), { status: "removed" });
    assert.deepEqual(await read(authPath), { openai: { type: "api_key", key: "other" } });
    assert.deepEqual(await removeCredentialIfType(dir, "openai", "oauth"), { status: "type_mismatch", storedType: "api_key" });
    assert.deepEqual(await removeCredentialIfType(dir, "nobody", "oauth"), { status: "not_found" });
  });
});

test("stores a credential and keeps the other providers; creates auth.json 0600", async () => {
  await withAgentDir({ anthropic: { type: "oauth", access: "old" }, openai: { type: "api_key", key: "other" } }, async (dir, authPath) => {
    await storeCredential(dir, "anthropic", { type: "api_key", key: "replacement" });
    assert.deepEqual(await read(authPath), { anthropic: { type: "api_key", key: "replacement" }, openai: { type: "api_key", key: "other" } });
  });
  await withAgentDir(undefined, async (dir, authPath) => {
    await storeCredential(dir, "openai", { type: "api_key", key: "k" });
    assert.equal((await stat(authPath)).mode & 0o777, 0o600);
    assert.deepEqual(await readCredentialTypes(dir), new Map([["openai", "api_key"]]));
  });
});

test("a stale API-key delete cannot remove an OAuth credential stored while it waited for the lock", async () => {
  await withAgentDir({ anthropic: { type: "api_key", key: "old" } }, async (dir, authPath) => {
    await mkdir(`${authPath}.lock`);
    const removal = removeCredentialIfType(dir, "anthropic", "api_key");
    await writeFile(authPath, JSON.stringify({ anthropic: { type: "oauth", access: "new", refresh: "r", expires: 1 } }));
    await rmdir(`${authPath}.lock`);
    assert.deepEqual(await removal, { status: "type_mismatch", storedType: "oauth" });
    assert.equal((await read(authPath)).anthropic?.access, "new");
  });
});

test("an auth.json with a byte-order mark or empty is read as pi reads it", async () => {
  for (const [label, content, before] of [
    ["BOM", `\uFEFF${JSON.stringify({ openai: { type: "api_key", key: "kept" } })}`, [["openai", "api_key"]]],
    ["empty", "", []],
  ] as const) {
    await withAgentDir(content, async (dir, authPath) => {
      assert.deepEqual(await readCredentialTypes(dir), new Map(before), label);
      await storeCredential(dir, "anthropic", { type: "api_key", key: "new" });
      assert.equal((await read(authPath)).anthropic?.key, "new", label);
      assert.deepEqual(await removeCredentialIfType(dir, "anthropic", "api_key"), { status: "removed" }, label);
      if (label === "BOM") assert.equal((await read(authPath)).openai?.key, "kept");
    });
  }
});

test("a linked auth.json is written through the link, locked on its real path", async () => {
  await withAgentDir(undefined, async (dir, authPath) => {
    const real = join(dir, "real-auth.json");
    await writeFile(real, "{}", { mode: 0o600 });
    await symlink(real, authPath);
    await mkdir(`${real}.lock`);
    const store = storeCredential(dir, "openai", { type: "api_key", key: "k" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(await read(real), {}, "waits for the lock on the real file");
    await rmdir(`${real}.lock`);
    await store;
    assert.equal((await read(real)).openai?.key, "k");
  });
});

test("a broken auth.json is left alone; its types read as none", async () => {
  await withAgentDir("{not json", async (dir, authPath) => {
    assert.deepEqual(await readCredentialTypes(dir), new Map());
    await assert.rejects(storeCredential(dir, "openai", { type: "api_key", key: "k" }), /not valid JSON/);
    await assert.rejects(storeCredential(dir, "__proto__", { type: "api_key", key: "k" }), /Invalid provider/);
    assert.equal(await readFile(authPath, "utf8"), "{not json");
  });
});
