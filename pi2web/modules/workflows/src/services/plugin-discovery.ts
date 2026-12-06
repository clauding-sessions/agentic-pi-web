// The workflow plugin packages the engine loads (11-plugins §4): the ones shipped with Pi2Web
// (`workflow-plugins/`, trusted with the server) and the global packages of Settings › Plugins.
// A package the user installed there is code they chose to run, as pi runs its extensions; project
// packages are not loaded here (the engine does not ask for project trust). Every plugin runs in
// the engine's plugin process (T14.9), as the same user: the explicit install is the decision to trust it.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DiscoveredPlugin } from "@pi2web/workflows";

/** `pi2web/workflow-plugins`, next to `modules/`. */
export const BUNDLED_PLUGINS_DIR = fileURLToPath(new URL("../../../../workflow-plugins", import.meta.url));

/** A folder with a `package.json` directly below `root`, sorted by name. */
export function bundledPlugins(root: string = BUNDLED_PLUGINS_DIR): DiscoveredPlugin[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name))
    .filter((dir) => existsSync(join(dir, "package.json")))
    .sort()
    .map((dir) => ({ dir, origin: "bundled" as const }));
}

/** The bundled plugins, then the packages (their installed folders and sources as pi lists them). */
export function discoverPlugins(packages: readonly { dir: string; source?: string }[], root?: string): DiscoveredPlugin[] {
  return [
    ...bundledPlugins(root),
    ...packages.map((entry) => ({ dir: entry.dir, origin: "package" as const, ...(entry.source ? { source: entry.source } : {}) })),
  ];
}
