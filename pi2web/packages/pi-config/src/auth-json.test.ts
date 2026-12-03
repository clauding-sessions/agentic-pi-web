import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { AuthJsonError, readCredentialTypes } from "./auth-json.ts";

const dir = mkdtempSync(join(tmpdir(), "p2w-auth-json-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("keeps each provider's credential type and nothing else", async () => {
  assert.deepEqual(await readCredentialTypes(dir), new Map());
  const file = join(dir, "auth.json");
  writeFileSync(file, `\uFEFF${JSON.stringify({
    openai: { type: "api_key", key: "sk-secret" },
    anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1, nested: { type: "x", token: "t" } },
    odd: { type: "other" },
    broken: "string",
  })}`);
  const types = await readCredentialTypes(dir);
  assert.deepEqual(types, new Map([["openai", "api_key"], ["anthropic", "oauth"]]));
  assert.doesNotMatch(JSON.stringify([...types]), /secret|"a"|"r"/);
  // An empty file is read as pi reads it: no credentials.
  writeFileSync(file, "");
  assert.deepEqual(await readCredentialTypes(dir), new Map());
});

test("a damaged file or a directory is an error, never a partial answer", async () => {
  const broken = mkdtempSync(join(dir, "b-"));
  writeFileSync(join(broken, "auth.json"), "{ not json");
  await assert.rejects(readCredentialTypes(broken), AuthJsonError);
  writeFileSync(join(broken, "auth.json"), "[1]");
  await assert.rejects(readCredentialTypes(broken), AuthJsonError);
  const folder = mkdtempSync(join(dir, "d-"));
  mkdirSync(join(folder, "auth.json"));
  await assert.rejects(readCredentialTypes(folder), AuthJsonError);
});
