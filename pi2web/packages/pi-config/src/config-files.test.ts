// pi's config files as Pi2Web writes them: only the changed keys, under pi's
// lock, never over a file pi could not read, through a link to its target.
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ModelsJsonError,
  PiLockError,
  SettingsFileError,
  customProviderIds,
  mergeSettings,
  normalizeModelsJson,
  providerNamesFrom,
  readModelsJson,
  updateGlobalSettings,
  withPiLock,
  writeModelsJson,
} from "./index.ts";

function dir(t: { after(fn: () => void): void }): string {
  const d = mkdtempSync(join(tmpdir(), "p2w-config-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

test("a settings update replaces only its keys and keeps the rest as pi wrote them", async (t) => {
  const d = dir(t);
  writeFileSync(join(d, "settings.json"), "\uFEFF" + JSON.stringify({ theme: "dark", enabledModels: ["a/*"], packages: ["npm:x"] }));
  await updateGlobalSettings(d, { enabledModels: undefined, defaultProvider: "p", defaultModel: "m" });
  assert.deepEqual(JSON.parse(readFileSync(join(d, "settings.json"), "utf8")), { theme: "dark", packages: ["npm:x"], defaultProvider: "p", defaultModel: "m" });
  assert.equal(lstatSync(join(d, "settings.json.lock"), { throwIfNoEntry: false }), undefined, "the lock is released");
});

test("a settings file pi could not read is never written", async (t) => {
  const d = dir(t);
  writeFileSync(join(d, "settings.json"), "{ broken");
  await assert.rejects(updateGlobalSettings(d, { defaultModel: "m" }), SettingsFileError);
  assert.equal(readFileSync(join(d, "settings.json"), "utf8"), "{ broken");
});

test("a linked settings.json stays a link; the target gets the change", async (t) => {
  const d = dir(t);
  mkdirSync(join(d, "dotfiles"));
  writeFileSync(join(d, "dotfiles", "settings.json"), "{}");
  mkdirSync(join(d, "agent"));
  symlinkSync(join(d, "dotfiles", "settings.json"), join(d, "agent", "settings.json"));
  await updateGlobalSettings(join(d, "agent"), { defaultThinkingLevel: "high" });
  assert.ok(lstatSync(join(d, "agent", "settings.json")).isSymbolicLink());
  assert.deepEqual(JSON.parse(readFileSync(join(d, "dotfiles", "settings.json"), "utf8")), { defaultThinkingLevel: "high" });
});

test("pi's lock: a held one is waited for, a stale one taken over, a lasting one refused", async (t) => {
  const d = dir(t);
  const file = join(d, "settings.json");
  // Held by pi for a moment.
  mkdirSync(`${file}.lock`);
  setTimeout(() => rmSync(`${file}.lock`, { recursive: true }), 100);
  assert.equal(await withPiLock(file, async () => "ran"), "ran");
  // Left behind by a process that died.
  mkdirSync(`${file}.lock`);
  const old = new Date(Date.now() - 60_000);
  utimesSync(`${file}.lock`, old, old);
  assert.equal(await withPiLock(file, async () => "ran"), "ran");
  // Held longer than Pi2Web waits.
  mkdirSync(`${file}.lock`);
  await assert.rejects(withPiLock(file, async () => "ran"), PiLockError);
});

test("project settings win; nested objects merge one level down, as pi's deepMergeSettings", () => {
  assert.deepEqual(
    mergeSettings({ defaultModel: "g", retry: { enabled: true, maxRetries: 3 }, enabledModels: ["a"] }, { retry: { maxRetries: 1 }, enabledModels: ["b"] }),
    { defaultModel: "g", retry: { enabled: true, maxRetries: 1 }, enabledModels: ["b"] },
  );
});

test("models.json reads as leniently as pi, and an unusable one is never replaced", async (t) => {
  const d = dir(t);
  assert.deepEqual(await readModelsJson(d), { providers: {} });
  writeFileSync(join(d, "models.json"), '\uFEFF{\n  // mine\n  "providers": { "x": { "name": "X Corp", "baseUrl": "http://h/v1", "models": [{ "id": "a", }], }, },\n}');
  const read = await readModelsJson(d);
  assert.deepEqual(providerNamesFrom(read), new Map([["x", "X Corp"]]));
  assert.deepEqual([...customProviderIds(read)], ["x"]);
  writeFileSync(join(d, "models.json"), '{ "providers": ');
  await assert.rejects(readModelsJson(d), ModelsJsonError);
  await assert.rejects(writeModelsJson(d, { providers: {} }), ModelsJsonError);
  assert.equal(readFileSync(join(d, "models.json"), "utf8"), '{ "providers": ');
});

test("models.json is written private and through a link; a link to nothing is refused", async (t) => {
  const d = dir(t);
  mkdirSync(join(d, "agent"));
  writeFileSync(join(d, "real.json"), "{}");
  symlinkSync(join(d, "real.json"), join(d, "agent", "models.json"));
  await writeModelsJson(join(d, "agent"), { providers: { x: { apiKey: "k", models: [{ id: "a", cost: { input: 1 } }, { id: " " }] } } });
  assert.ok(lstatSync(join(d, "agent", "models.json")).isSymbolicLink());
  assert.equal(statSync(join(d, "real.json")).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(join(d, "real.json"), "utf8")), {
    providers: { x: { apiKey: "k", models: [{ id: "a", cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 } }] } },
  });
  rmSync(join(d, "real.json"));
  await assert.rejects(writeModelsJson(join(d, "agent"), { providers: {} }), ModelsJsonError);
});

test("cost groups: completed with zeros, dropped when empty or not numbers", () => {
  const out = normalizeModelsJson({ providers: { x: { models: [{ id: "a", cost: {} }, { id: "b", cost: { input: "1" } }, { id: "c", cost: { output: 2 } }] } } });
  assert.deepEqual(out, { providers: { x: { models: [{ id: "a" }, { id: "b" }, { id: "c", cost: { output: 2, input: 0, cacheRead: 0, cacheWrite: 0 } }] } } });
});
