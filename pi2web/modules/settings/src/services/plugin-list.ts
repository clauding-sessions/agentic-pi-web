// The packages pi loads for a folder. pi names them and where they are
// installed (`pi list`); their entries (filters, disabled) come from the
// settings files; what each holds is counted from its files
// (plugin-resources.ts). Project packages count only in a folder pi trusts.
import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { globalSettingsPath, projectSettingsPath, readSettingsFile, TrustStore, type Settings } from "@pi2web/pi-config";
import type { ServerContext } from "@pi2web/server";
import { isRecord } from "@pi2web/shared/is-record";
import { packageResources, RESOURCE_TYPES, resourceInfo, topLevelExtensions, type PackageFilter } from "./plugin-resources.ts";
import { configuredVersion, isSourceCheckable, packageIdentity } from "./plugin-source.ts";
import type { PluginDiagnostic, PluginPackageInfo, PluginResourceCounts, PluginScope, PluginsResponse } from "../models/plugin-types.ts";

/** A package entry of one settings file. */
export interface PackageEntry {
  source: string;
  scope: PluginScope;
  /** The entry's object form, when it is one. */
  filter?: PackageFilter;
}

interface ListedPackage {
  display: string;
  installedPath?: string;
}

const CONTROL = /\p{Cc}/u;
const emptyCounts = (): PluginResourceCounts => ({ extensions: 0, skills: 0, prompts: 0, themes: 0 });

/** `pi list`'s text: "User packages:" / "Project packages:", a source line (2 spaces), its path (4 spaces). */
export function parsePiList(stdout: string): Record<PluginScope, ListedPackage[]> {
  const out: Record<PluginScope, ListedPackage[]> = { global: [], project: [] };
  let section: ListedPackage[] | undefined;
  for (const line of stdout.split("\n")) {
    if (line === "User packages:") section = out.global;
    else if (line === "Project packages:") section = out.project;
    else if (section && /^ {4}\S/.test(line)) {
      const last = section.at(-1);
      if (last && last.installedPath === undefined) last.installedPath = line.slice(4);
    } else if (section && /^ {2}\S/.test(line)) section.push({ display: line.slice(2) });
  }
  return out;
}

/** The `packages` list of a settings object, checked; entries pi could not use are reported. */
export function packageEntries(settings: Settings, scope: PluginScope, diagnostics: PluginDiagnostic[]): PackageEntry[] {
  const list = Array.isArray(settings.packages) ? (settings.packages as unknown[]) : [];
  const entries: PackageEntry[] = [];
  for (const item of list) {
    const source = typeof item === "string" ? item : isRecord(item) && typeof item.source === "string" ? item.source : undefined;
    if (source === undefined || source === "" || CONTROL.test(source)) {
      diagnostics.push({ type: "warning", message: `A ${scope} package entry is not a usable source.` });
      continue;
    }
    if (typeof item === "string") {
      entries.push({ source, scope });
      continue;
    }
    const filter: PackageFilter = {};
    const record = item as Record<string, unknown>;
    for (const type of RESOURCE_TYPES) {
      const value = record[type];
      if (Array.isArray(value)) filter[type] = value.filter((v): v is string => typeof v === "string");
    }
    if (record.autoload === false) filter.autoload = false;
    entries.push({ source, scope, filter });
  }
  return entries;
}

/** An entry turned off by Pi Web's switch (and pi config's "none"): all four lists empty. */
export function isDisabledEntry(entry: unknown): boolean {
  return isRecord(entry) && RESOURCE_TYPES.every((type) => Array.isArray(entry[type]) && (entry[type] as unknown[]).length === 0);
}

async function readPackageJson(installedPath: string): Promise<{ packageName?: string; version?: string; description?: string }> {
  try {
    const dir = (await stat(installedPath)).isDirectory() ? installedPath : dirname(installedPath);
    const handle = await open(join(dir, "package.json"), constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 1024 * 1024) return {};
      const parsed: unknown = JSON.parse((await handle.readFile("utf8")).replace(/^\uFEFF/, ""));
      if (!isRecord(parsed)) return {};
      const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 2_000) : undefined);
      return { packageName: text(parsed.name), version: text(parsed.version), description: text(parsed.description) };
    } finally {
      await handle.close();
    }
  } catch {
    return {};
  }
}

export class PluginLister {
  private readonly ctx: ServerContext;
  private readonly trust: TrustStore;

  constructor(ctx: ServerContext) {
    this.ctx = ctx;
    this.trust = new TrustStore(ctx.config.piAgentDir);
  }

  trusted(cwd: string): Promise<boolean> {
    return this.trust.status(cwd, this.ctx.config.home).then((s) => s.trusted, () => false);
  }

  /** A settings file's object, `{}` when it is missing; an unreadable one is reported and counts as empty. */
  async settings(path: string, diagnostics: PluginDiagnostic[]): Promise<Settings> {
    try {
      return await readSettingsFile(path);
    } catch (error) {
      diagnostics.push({ type: "error", message: error instanceof Error ? error.message : "Settings cannot be read" });
      return {};
    }
  }

  async list(cwd: string): Promise<PluginsResponse> {
    const { config, processes } = this.ctx;
    const trusted = await this.trusted(cwd);
    const diagnostics: PluginDiagnostic[] = [];
    const globalSettings = await this.settings(globalSettingsPath(config.piAgentDir), diagnostics);
    const projectSettings = trusted ? await this.settings(projectSettingsPath(cwd), diagnostics) : {};
    const entries = [...packageEntries(globalSettings, "global", diagnostics), ...packageEntries(projectSettings, "project", diagnostics)];

    const listed = await processes
      .cli(["list", trusted ? "--approve" : "--no-approve"], { cwd, timeoutMs: 30_000, maxOutputBytes: 1024 * 1024, env: { FORCE_COLOR: "0", NO_COLOR: "1" } })
      .then((r) => (r.code === 0 ? parsePiList(r.stdout) : undefined), () => undefined);
    if (!listed) diagnostics.push({ type: "error", message: "pi could not list the packages." });
    const installed = new Map<PackageEntry, string>();
    for (const scope of ["global", "project"] as const) {
      const mine = entries.filter((e) => e.scope === scope);
      const theirs = listed?.[scope] ?? [];
      // pi lists the entries in the settings' order; anything else and its paths are not trusted.
      const matches = theirs.length === mine.length && mine.every((e, i) => theirs[i]?.display === (e.filter ? `${e.source} (filtered)` : e.source));
      if (listed && !matches) diagnostics.push({ type: "warning", message: `pi listed other ${scope} packages than the settings name; reload the list.` });
      if (matches) mine.forEach((e, i) => {
        const path = theirs[i]?.installedPath;
        if (path?.startsWith("/")) installed.set(e, path);
      });
    }

    // Who owns a resource, as pi decides: a project entry replaces the global
    // one of the same package, unless it is an `autoload: false` delta; the
    // first entry that names a file keeps it.
    const home = config.home;
    const baseDir = (e: PackageEntry) => (e.scope === "global" ? config.piAgentDir : join(cwd, ".pi"));
    const projectIds = new Map(entries.filter((e) => e.scope === "project").map((e) => [packageIdentity(e.source, baseDir(e), home), e]));
    const claimed = new Set<string>();
    const totals = emptyCounts();
    const ordered = [...entries.filter((e) => e.scope === "project"), ...entries.filter((e) => e.scope === "global")];
    const infos = new Map<PackageEntry, PluginPackageInfo>();
    for (const entry of ordered) {
      const path = installed.get(entry);
      const counts = emptyCounts();
      const resources = [];
      const projectEntry = entry.scope === "global" ? projectIds.get(packageIdentity(entry.source, baseDir(entry), home)) : undefined;
      const replaced = projectEntry !== undefined && projectEntry.filter?.autoload !== false;
      if (path && !replaced) {
        const found = packageResources(path, entry.filter);
        const root = (await stat(path).then((s) => s.isDirectory(), () => false)) ? path : dirname(path);
        for (const type of RESOURCE_TYPES) {
          for (const resource of found[type]) {
            if (claimed.has(resource.path)) continue;
            claimed.add(resource.path);
            if (!resource.enabled) continue;
            counts[type] += 1;
            totals[type] += 1;
            resources.push(resourceInfo(resource.path, type, root));
          }
        }
      }
      if (!path) diagnostics.push({ type: "warning", source: entry.source, message: "Configured package path was not found." });
      const disabled = entry.filter !== undefined && isDisabledEntry(entry.filter);
      const total = counts.extensions + counts.skills + counts.prompts + counts.themes;
      infos.set(entry, {
        source: entry.source,
        scope: entry.scope,
        canCheckForUpdates: isSourceCheckable(entry.source),
        filtered: entry.filter !== undefined,
        disabled,
        ...(path ? { installedPath: path } : {}),
        ...(path ? await readPackageJson(path) : {}),
        ...(configuredVersion(entry.source) ? { configuredVersion: configuredVersion(entry.source) } : {}),
        counts,
        resources,
        status: disabled ? "disabled" : total > 0 ? "loaded" : path ? "installed" : "missing",
      });
    }

    const stringsOf = (s: Settings) => (Array.isArray(s.extensions) ? s.extensions.filter((v): v is string => typeof v === "string") : []);
    const standalone = [
      ...topLevelExtensions(config.piAgentDir, stringsOf(globalSettings), home).map((r) => ({ ...r, scope: "global" as const, base: config.piAgentDir })),
      ...(trusted ? topLevelExtensions(join(cwd, ".pi"), stringsOf(projectSettings), home).map((r) => ({ ...r, scope: "project" as const, base: join(cwd, ".pi") })) : []),
    ].map(({ path, enabled, scope, base }) => ({ ...resourceInfo(path, "extensions", base), kind: "extension" as const, scope, enabled }));
    totals.extensions += standalone.filter((e) => e.enabled).length;

    return {
      packages: entries.map((e) => infos.get(e)).filter((p): p is PluginPackageInfo => p !== undefined),
      standaloneExtensions: standalone,
      totals,
      diagnostics,
      projectResourcesLoaded: trusted,
    };
  }

  /** The configured entries of a folder, as the list reads them. */
  async entries(cwd: string): Promise<PackageEntry[]> {
    const diagnostics: PluginDiagnostic[] = [];
    const global = await this.settings(globalSettingsPath(this.ctx.config.piAgentDir), diagnostics);
    const project = (await this.trusted(cwd)) ? await this.settings(projectSettingsPath(cwd), diagnostics) : {};
    return [...packageEntries(global, "global", diagnostics), ...packageEntries(project, "project", diagnostics)];
  }
}
