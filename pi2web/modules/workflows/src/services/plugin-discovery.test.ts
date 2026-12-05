import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { BUNDLED_PLUGINS_DIR, bundledPlugins, discoverPlugins } from "./plugin-discovery.ts";

test("the plugins shipped with Pi2Web are found next to modules/, one per folder with a package.json", () => {
  const names = bundledPlugins(BUNDLED_PLUGINS_DIR).map((plugin) => basename(plugin.dir));
  assert.deepEqual(names, ["email", "github", "http", "telegram"]);
  assert.ok(bundledPlugins(BUNDLED_PLUGINS_DIR).every((plugin) => plugin.origin === "bundled"));
});

test("a folder without a package.json, a file and a missing root are not plugins", () => {
  const root = mkdtempSync(join(tmpdir(), "p2w-plugins-"));
  mkdirSync(join(root, "with-manifest"));
  writeFileSync(join(root, "with-manifest", "package.json"), "{}");
  mkdirSync(join(root, "without-manifest"));
  writeFileSync(join(root, "loose.json"), "{}");
  assert.deepEqual(bundledPlugins(root).map((plugin) => basename(plugin.dir)), ["with-manifest"]);
  assert.deepEqual(bundledPlugins(join(root, "missing")), []);
});

test("the bundled plugins come first, then the packages with their origin and source", () => {
  const found = discoverPlugins([{ dir: "/home/u/.pi/npm/pi-x", source: "npm:pi-x" }, { dir: "/opt/pkg" }], BUNDLED_PLUGINS_DIR);
  assert.equal(found.filter((plugin) => plugin.origin === "bundled").length, 4);
  assert.deepEqual(found.slice(4), [
    { dir: "/home/u/.pi/npm/pi-x", origin: "package", source: "npm:pi-x" },
    { dir: "/opt/pkg", origin: "package" },
  ]);
});
