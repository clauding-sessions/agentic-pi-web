// Patterns in Settings › Sandbox (T8.1/3, @pi2web/shared/path-glob): a granted
// folder written with `*` or `?` becomes the folders and files that match it
// when a sandbox is set up, a bounded walk from its plain start; a freed
// sensitive place written as a pattern frees the places it matches.
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { globMatches, isGlob, partPattern } from "@pi2web/shared/path-glob";

/** At most this many paths per pattern, and folders looked into on the way. */
const MAX_MATCHES = 50;
const MAX_WALKED = 200;

/** The existing paths `pattern` matches, sorted; a plain path is itself (the policy skips a missing one). */
export async function expandPattern(pattern: string): Promise<string[]> {
  if (!isGlob(pattern)) return [pattern];
  const parts = pattern.split("/").slice(1);
  let found = ["/"];
  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1;
    const next: string[] = [];
    for (const dir of found.slice(0, MAX_WALKED)) {
      if (!isGlob(part)) {
        next.push(join(dir, part));
        continue;
      }
      const matcher = partPattern(part);
      const names = await readdir(dir).catch(() => [] as string[]);
      for (const name of names.sort()) if (matcher.test(name)) next.push(join(dir, name));
    }
    found = last ? next : await onlyDirectories(next);
  }
  const existing = await Promise.all(found.map(async (path) => ((await stat(path).catch(() => undefined)) ? path : undefined)));
  return existing.filter((path): path is string => path !== undefined).slice(0, MAX_MATCHES);
}

async function onlyDirectories(paths: readonly string[]): Promise<string[]> {
  const kept = await Promise.all(paths.slice(0, MAX_WALKED).map(async (path) => ((await stat(path).catch(() => undefined))?.isDirectory() ? path : undefined)));
  return kept.filter((path): path is string => path !== undefined);
}

/** The places of `places` that an entry of `freed` names or matches. */
export function freedPlaces(freed: readonly string[], places: readonly string[]): string[] {
  return places.filter((place) => freed.some((entry) => (isGlob(entry) ? globMatches(entry, place) : entry === place)));
}
