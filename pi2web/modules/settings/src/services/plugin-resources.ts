// What a pi package (docs/packages.md) and the top-level extension folders
// hold, found the way pi's package manager finds it, read only: no code runs.
// A package's `pi` manifest in package.json lists resources (paths, globs,
// `!` exclusions); without one the conventional folders extensions/, skills/,
// prompts/ and themes/ count. A settings entry's object form narrows that
// (`[]` none, `!glob`, `+path`, `-path`). Globs use Node's matcher where pi
// uses minimatch, and .gitignore files inside a package are not applied; both
// only change what the panel counts, never what pi loads.
import { globSync, readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { basename, dirname, extname, join, matchesGlob, normalize, relative, resolve, sep } from "node:path";
import { isRecord } from "@pi2web/shared/is-record";
import type { PluginResourceInfo, PluginResourceKind } from "../models/plugin-types.ts";

export const RESOURCE_TYPES = ["extensions", "skills", "prompts", "themes"] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];
export type PackageFilter = Partial<Record<ResourceType, string[]>> & { autoload?: boolean };
export interface FoundResource {
  path: string;
  enabled: boolean;
}

const FILE_PATTERNS: Record<ResourceType, RegExp> = { extensions: /\.(ts|js)$/, skills: /\.md$/, prompts: /\.md$/, themes: /\.json$/ };
const KIND: Record<ResourceType, PluginResourceKind> = { extensions: "extension", skills: "skill", prompts: "prompt", themes: "theme" };
/** Directory entries one listing reads at most: a package is no reason to walk a whole disk. */
const WALK_BUDGET = 20_000;

class Walk {
  left = WALK_BUDGET;
  list(dir: string): Dirent[] {
    if (this.left <= 0) return [];
    try {
      const entries = readdirSync(dir, { withFileTypes: true });
      this.left -= entries.length;
      return entries;
    } catch {
      return [];
    }
  }
}

/** A directory entry's kind, through a link as pi follows it; undefined for a broken link. */
function kindOf(dir: string, entry: Dirent): { isDir: boolean; isFile: boolean } | undefined {
  if (!entry.isSymbolicLink()) return { isDir: entry.isDirectory(), isFile: entry.isFile() };
  try {
    const info = statSync(join(dir, entry.name));
    return { isDir: info.isDirectory(), isFile: info.isFile() };
  } catch {
    return undefined;
  }
}

const exists = (path: string) => {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
};

function collectFiles(dir: string, pattern: RegExp, walk: Walk): string[] {
  const files: string[] = [];
  for (const entry of walk.list(dir)) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const kind = kindOf(dir, entry);
    const full = join(dir, entry.name);
    if (kind?.isDir) files.push(...collectFiles(full, pattern, walk));
    else if (kind?.isFile && pattern.test(entry.name)) files.push(full);
  }
  return files;
}

/** A folder with SKILL.md is one skill; Markdown files directly in the skills root are skills too. */
function collectSkills(dir: string, root: string, walk: Walk): string[] {
  const entries = walk.list(dir);
  const skillFile = entries.find((e) => e.name === "SKILL.md" && kindOf(dir, e)?.isFile);
  if (skillFile) return [join(dir, "SKILL.md")];
  const found: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const kind = kindOf(dir, entry);
    const full = join(dir, entry.name);
    if (kind?.isFile && entry.name.endsWith(".md") && dir === root) found.push(full);
    else if (kind?.isDir) found.push(...collectSkills(full, root, walk));
  }
  return found;
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((v) => typeof v === "string") ? (value as string[]) : undefined;
}

/** package.json's `pi` lists; undefined without a usable package.json. */
export function readPiManifest(root: string): Partial<Record<ResourceType, string[]>> | undefined {
  let parsed: unknown;
  try {
    const path = join(root, "package.json");
    if (statSync(path).size > 1024 * 1024) return undefined;
    parsed = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || !isRecord(parsed.pi)) return undefined;
  const manifest: Partial<Record<ResourceType, string[]>> = {};
  for (const type of RESOURCE_TYPES) {
    const list = stringList(parsed.pi[type]);
    if (list) manifest[type] = list;
  }
  return manifest;
}

/** A folder's own extension entry: the manifest's, or index.ts / index.js. */
function extensionEntries(dir: string): string[] | undefined {
  const listed = (readPiManifest(dir)?.extensions ?? []).map((p) => resolve(dir, p)).filter(exists);
  if (listed.length > 0) return listed;
  for (const index of ["index.ts", "index.js"]) if (exists(join(dir, index))) return [join(dir, index)];
  return undefined;
}

function collectExtensions(dir: string, walk: Walk): string[] {
  const own = extensionEntries(dir);
  if (own) return own;
  const found: string[] = [];
  for (const entry of walk.list(dir)) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const kind = kindOf(dir, entry);
    const full = join(dir, entry.name);
    if (kind?.isFile && /\.(ts|js)$/.test(entry.name)) found.push(full);
    else if (kind?.isDir) found.push(...(extensionEntries(full) ?? []));
  }
  return found;
}

function collectResourceFiles(dir: string, type: ResourceType, walk: Walk): string[] {
  if (type === "skills") return collectSkills(dir, dir, walk);
  if (type === "extensions") return collectExtensions(dir, walk);
  return collectFiles(dir, FILE_PATTERNS[type], walk);
}

function collectFromPaths(paths: string[], type: ResourceType, walk: Walk): string[] {
  const files: string[] = [];
  for (const path of paths) {
    let info;
    try {
      info = statSync(path);
    } catch {
      continue;
    }
    if (info.isFile()) files.push(path);
    else if (info.isDirectory()) files.push(...collectResourceFiles(path, type, walk));
  }
  return files;
}

const isOverride = (s: string) => s.startsWith("!") || s.startsWith("+") || s.startsWith("-");
const hasGlob = (s: string) => s.includes("*") || s.includes("?");
const posix = (p: string) => p.split(sep).join("/");

/** Glob entries find visible paths only; exact entries may name dot paths. */
function expandGlob(pattern: string, root: string): string[] {
  let matches: string[];
  try {
    matches = globSync(pattern, { cwd: root });
  } catch {
    return [];
  }
  return matches
    .map((m) => resolve(root, m))
    .filter((p) => relative(root, p).split(sep).every((segment) => segment === ".." || !segment.startsWith(".")))
    .sort();
}

function manifestFiles(root: string, entries: string[], type: ResourceType, walk: Walk): string[] {
  const paths = entries.filter((e) => !isOverride(e)).flatMap((e) => (hasGlob(e) ? expandGlob(e, root) : [resolve(root, e)]));
  return collectFromPaths(paths, type, walk);
}

/** The names a pattern is tried against: relative path, file name, absolute path, and for a skill its folder. */
function candidates(filePath: string, baseDir: string, withName: boolean): string[] {
  const list = [posix(relative(baseDir, filePath)), posix(filePath)];
  if (withName) list.push(basename(filePath));
  if (basename(filePath) === "SKILL.md") {
    const parent = dirname(filePath);
    list.push(posix(relative(baseDir, parent)), posix(parent));
    if (withName) list.push(basename(parent));
  }
  return list;
}

function matchesAny(filePath: string, patterns: string[], baseDir: string): boolean {
  const names = candidates(filePath, baseDir, true);
  return patterns.some((pattern) => {
    const glob = posix(normalize(pattern));
    return names.some((name) => {
      try {
        return matchesGlob(name, glob);
      } catch {
        return false;
      }
    });
  });
}

function matchesAnyExact(filePath: string, patterns: string[], baseDir: string): boolean {
  const names = candidates(filePath, baseDir, false);
  return patterns.some((pattern) => names.includes(posix(normalize(pattern.replace(/^\.[/\\]/, "")))));
}

/** Plain patterns include, `!` excludes, `+` adds back exact paths, `-` removes exact paths. */
export function applyPatterns(all: string[], patterns: string[], baseDir: string): Set<string> {
  const pick = (prefix: string) => patterns.filter((p) => p.startsWith(prefix)).map((p) => p.slice(1));
  const includes = patterns.filter((p) => !isOverride(p));
  const [excludes, forceIn, forceOut] = [pick("!"), pick("+"), pick("-")];
  let result = includes.length === 0 ? [...all] : all.filter((f) => matchesAny(f, includes, baseDir));
  if (excludes.length > 0) result = result.filter((f) => !matchesAny(f, excludes, baseDir));
  for (const f of all) if (forceIn.length > 0 && !result.includes(f) && matchesAnyExact(f, forceIn, baseDir)) result.push(f);
  if (forceOut.length > 0) result = result.filter((f) => !matchesAnyExact(f, forceOut, baseDir));
  return new Set(result);
}

/** Settings overrides on top-level resources: everything is on unless `!`/`-` turns it off (`+` back on). */
function enabledByOverrides(filePath: string, patterns: string[], baseDir: string): boolean {
  const pick = (prefix: string) => patterns.filter((p) => p.startsWith(prefix)).map((p) => p.slice(1));
  let enabled = !matchesAny(filePath, pick("!"), baseDir);
  if (matchesAnyExact(filePath, pick("+"), baseDir)) enabled = true;
  if (matchesAnyExact(filePath, pick("-"), baseDir)) enabled = false;
  return enabled;
}

/** Everything of one type the package offers, after its manifest's own patterns. */
function offered(root: string, type: ResourceType, walk: Walk): string[] {
  const entries = readPiManifest(root)?.[type];
  if (entries && entries.length > 0) {
    const all = manifestFiles(root, entries, type, walk);
    const own = entries.filter(isOverride);
    return own.length > 0 ? [...applyPatterns(all, own, root)] : all;
  }
  const dir = join(root, type);
  return exists(dir) ? collectResourceFiles(dir, type, walk) : [];
}

/** A delta entry's patterns in order: the last one naming a file decides; files no pattern names are not its own. */
function deltaResources(all: string[], patterns: string[], baseDir: string): FoundResource[] {
  const result = new Map<string, boolean>();
  for (const pattern of patterns) {
    const target = isOverride(pattern) ? pattern.slice(1) : pattern;
    const exact = pattern.startsWith("+") || pattern.startsWith("-");
    const enabled = !pattern.startsWith("-") && !pattern.startsWith("!");
    for (const f of all) if (exact ? matchesAnyExact(f, [target], baseDir) : matchesAny(f, [target], baseDir)) result.set(f, enabled);
  }
  return [...result].map(([path, enabled]) => ({ path, enabled }));
}

/**
 * A package's resources by type, each on or off. `filter` is the settings
 * entry's object form; `autoload: false` (a project delta over the global
 * entry) yields only the resources its patterns name.
 */
export function packageResources(root: string, filter?: PackageFilter): Record<ResourceType, FoundResource[]> {
  const walk = new Walk();
  const manifest = readPiManifest(root);
  const hasManifest = manifest !== undefined && RESOURCE_TYPES.some((t) => manifest[t] !== undefined);
  const out = {} as Record<ResourceType, FoundResource[]>;
  for (const type of RESOURCE_TYPES) {
    const patterns = filter?.[type];
    if (filter?.autoload === false) {
      out[type] = deltaResources(patterns?.length ? offered(root, type, walk) : [], patterns ?? [], root);
    } else if (patterns !== undefined) {
      const all = offered(root, type, walk);
      const on = patterns.length === 0 ? new Set<string>() : applyPatterns(all, patterns, root);
      out[type] = all.map((path) => ({ path, enabled: on.has(path) }));
    } else if (hasManifest && manifest[type] === undefined) {
      out[type] = [];
    } else {
      out[type] = offered(root, type, walk).map((path) => ({ path, enabled: true }));
    }
  }
  return out;
}

/**
 * Top-level extensions of one scope: `<base>/extensions` discovered, plus
 * the plain paths of the settings' `extensions` list (relative to `base`);
 * the list's `!`/`+`/`-` entries switch them.
 */
export function topLevelExtensions(base: string, settingsEntries: string[], home: string): FoundResource[] {
  const walk = new Walk();
  const found = new Map<string, boolean>();
  for (const path of collectExtensions(join(base, "extensions"), walk)) found.set(path, enabledByOverrides(path, settingsEntries, base));
  const plain = settingsEntries.filter((e) => !isOverride(e) && !hasGlob(e) && !e.startsWith("builtin:"));
  const patterns = settingsEntries.filter((e) => isOverride(e) || hasGlob(e));
  const expand = (p: string) => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : resolve(base, p));
  const listed = collectFromPaths(plain.map(expand), "extensions", walk);
  const on = applyPatterns(listed, patterns, base);
  for (const path of listed) if (!found.has(path)) found.set(path, on.has(path));
  return [...found].map(([path, enabled]) => ({ path, enabled }));
}

/** The name the panel shows: a skill's folder, an index file's folder, a file without its extension. */
export function resourceName(path: string, kind: PluginResourceKind): string {
  const file = basename(path);
  const ext = extname(file);
  if (kind === "skill" && file.toLowerCase() === "skill.md") return basename(dirname(path));
  if (kind === "extension" && /^index\.(ts|js)$/.test(file)) return basename(dirname(path));
  return ext ? file.slice(0, -ext.length) : file;
}

export function resourceInfo(path: string, type: ResourceType, baseDir: string): PluginResourceInfo {
  const kind = KIND[type];
  const rel = relative(baseDir, path);
  return { kind, name: resourceName(path, kind), path, relativePath: rel && !rel.startsWith("..") ? posix(rel) : path };
}
