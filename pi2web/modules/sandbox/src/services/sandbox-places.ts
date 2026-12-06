// What Settings › Sandbox offers besides the settings (T8.1/3, T8.1/8): the
// tool folders found in the home, suggested to grant for reading with one
// click (programs and their libraries, never files with credentials such as
// ~/.npmrc, ~/.cargo/credentials or ~/.gitconfig, which may hold a token), and
// the sensitive places the sandbox keeps read-only or hidden in a grant (the
// page lists the ones that exist).
import { lstat, stat } from "node:fs/promises";
import { join } from "node:path";
import { sensitivePaths, type SandboxPlatform, type SensitivePath } from "@pi2web/sandbox";

const TOOL_FOLDERS: readonly string[] = [
  ".nvm",
  ".volta",
  ".fnm",
  ".bun/bin",
  ".deno/bin",
  ".cargo/bin",
  ".rustup",
  "go/bin",
  ".pyenv",
  ".local/bin",
  ".local/share/pnpm",
  ".sdkman/candidates",
];

export const sandboxPlatform = (): SandboxPlatform => (process.platform === "darwin" ? "darwin" : "linux");

/** The tool folders that exist in `home`. */
export async function toolFolderSuggestions(home: string): Promise<string[]> {
  const paths = TOOL_FOLDERS.map((name) => join(home, name));
  const found = await Promise.all(paths.map(async (path) => ((await stat(path).catch(() => undefined))?.isDirectory() ? path : undefined)));
  return found.filter((path): path is string => path !== undefined);
}

/** The sensitive places of this machine's home. */
export function sensitivePlaces(home: string): SensitivePath[] {
  return sensitivePaths(home, sandboxPlatform());
}

/** The ones that exist, for the page's switches (a missing one stays protected; a path or pattern frees it). */
export async function existingSensitivePlaces(home: string): Promise<SensitivePath[]> {
  const places = sensitivePlaces(home);
  const found = await Promise.all(places.map(async (place) => ((await lstat(place.path).catch(() => undefined)) ? place : undefined)));
  return found.filter((place): place is SensitivePath => place !== undefined);
}
