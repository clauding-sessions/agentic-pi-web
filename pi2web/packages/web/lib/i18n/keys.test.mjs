// T10.2: the four languages are complete. registry.test.mjs checks that every
// locale has English's keys and placeholders; this file checks the other
// direction (every key the client code names exists) and that no text still
// names Pi Web, its command or its variables.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { getLocalePlugin, getSupportedLocales } = await jiti.import("./registry.ts");

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const english = getLocalePlugin("en").messages;
const keys = new Set(Object.keys(english));
const namespaces = new Set([...keys].map((key) => key.split(".")[0]));

/** Literals in a message namespace that are no message key: setting names, file names, sites. */
const NOT_KEYS = new Set(["codemode.inlineBudget", "codemode.mode", "mcp.json", "mcp.so", "skills.sh", "trust.json", "trust.trusted"]);

function sourceFiles() {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (name === "node_modules" || name === "dist" || name === "messages") continue;
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !name.includes(".test.")) files.push(path);
    }
  };
  for (const dir of ["components", "hooks", "lib", "src"]) {
    try {
      walk(join(webRoot, dir));
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return files;
}

const sources = sourceFiles().map((path) => ({ path: relative(webRoot, path), text: readFileSync(path, "utf8") }));

test("every message key the client names exists in English, hence in every locale", () => {
  assert.ok(sources.length > 100, "the client sources were found");
  const missing = [];
  for (const { path, text } of sources) {
    for (const [, key] of text.matchAll(/["'`]([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)+)["'`]/g)) {
      if (namespaces.has(key.split(".")[0]) && !keys.has(key) && !NOT_KEYS.has(key)) missing.push(`${path}: ${key}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("every key built from a template has messages under its prefix", () => {
  const empty = [];
  for (const { path, text } of sources) {
    for (const [, prefix] of text.matchAll(/`([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)*\.)\$\{/g)) {
      if (!namespaces.has(prefix.split(".")[0])) continue;
      if (![...keys].some((key) => key.startsWith(prefix))) empty.push(`${path}: ${prefix}`);
    }
  }
  assert.deepEqual(empty, []);
});

test("no text names Pi Web, its command or its variables", () => {
  for (const locale of getSupportedLocales()) {
    const named = Object.entries(getLocalePlugin(locale).messages)
      .filter(([, message]) => /Pi[ -]Web|pi-web|PI_WEB_/i.test(message))
      .map(([key]) => key);
    assert.deepEqual(named, [], `${locale} still names Pi Web`);
  }
});

test("every locale's message is a non-empty text", () => {
  for (const locale of getSupportedLocales()) {
    const empty = Object.entries(getLocalePlugin(locale).messages).filter(([, message]) => typeof message !== "string" || message.trim() === "");
    assert.deepEqual(empty, [], locale);
  }
});
