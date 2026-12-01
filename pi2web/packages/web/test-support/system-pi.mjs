// The installed pi's own modules, for tests that check Pi2Web's code against
// pi's. Pi2Web bundles no pi, so these tests use the system pi (`pi` on PATH,
// or P2W_PI_BIN) and skip without one.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const CODING_AGENT = "@earendil-works/pi-coding-agent";

function findPiPackage() {
  let bin = process.env.P2W_PI_BIN;
  try {
    bin ??= execFileSync("sh", ["-c", "command -v pi"], { encoding: "utf8" }).trim();
    let dir = dirname(realpathSync(bin));
    while (dir !== dirname(dir)) {
      const manifest = join(dir, "package.json");
      if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name === CODING_AGENT) return dir;
      dir = dirname(dir);
    }
  } catch {
    // No pi on PATH.
  }
  return undefined;
}

const piDir = findPiPackage();

/** For `test(name, { skip: skipWithoutPi }, …)`. */
export const skipWithoutPi = piDir ? false : "pi not installed";

function packageDir(name) {
  if (name === CODING_AGENT) return piDir;
  // pi's dependencies sit in its own node_modules, or beside it when hoisted.
  for (const base of [join(piDir, "node_modules"), dirname(dirname(piDir))]) {
    if (existsSync(join(base, name, "package.json"))) return join(base, name);
  }
  throw new Error(`${name} not found next to the system pi at ${piDir}`);
}

function entryOf(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const root = typeof manifest.exports === "object" ? manifest.exports["."] : manifest.exports;
  const entry = typeof root === "string" ? root : root?.import ?? root?.default ?? manifest.module ?? manifest.main ?? "index.js";
  return join(dir, typeof entry === "string" ? entry : entry.default);
}

/** A pi package (`@earendil-works/pi-tui`) or one of its files (`dist/utils/json.js`); undefined without pi. */
export async function importSystemPi(name, file) {
  if (!piDir) return undefined;
  const dir = packageDir(name);
  return import(pathToFileURL(file ? join(dir, file) : entryOf(dir)).href);
}
