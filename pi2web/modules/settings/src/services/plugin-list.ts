// The packages pi loads for a folder, as pi's own resolver finds them (T14.5,
// T6.4/1): `DefaultPackageManager` in the control process's bridge names the
// configured packages, where each is installed and every resource it holds,
// each on or off by the settings' filters (piResources). The settings files
// add only what the resolver does not say: entries pi cannot use and Pi Web's
// off switch (all four lists empty). Project packages count only in a folder pi trusts.
import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ResolvedResourceView } from "@pi2web/bridge";
import { globalSettingsPath, projectSettingsPath, readSettingsFile, TrustStore, type Settings } from "@pi2web/pi-config";
import { piResources, type ServerContext } from "@pi2web/server";
import { isRecord } from "@pi2web/shared/is-record";
import { RESOURCE_TYPES, resourceInfo } from "./plugin-resources.ts";
import { configuredVersion, isSourceCheckable } from "./plugin-source.ts";
import type { PluginDiagnostic, PluginPackageInfo, PluginResourceCounts, PluginScope, PluginsResponse } from "../models/plugin-types.ts";

const CONTROL = /\p{Cc}/u;
const emptyCounts = (): PluginResourceCounts => ({ extensions: 0, skills: 0, prompts: 0, themes: 0 });
const scopeOf = (scope: string): PluginScope => (scope === "project" ? "project" : "global");
const key = (scope: PluginScope, source: string) => `${scope}\0${source}`;

/** An entry turned off by Pi Web's switch (and pi config's "none"): all four lists empty. */
export function isDisabledEntry(entry: unknown): boolean {
  return isRecord(entry) && RESOURCE_TYPES.every((type) => Array.isArray(entry[type]) && (entry[type] as unknown[]).length === 0);
}

/** The switched-off entries of a settings object by source; an entry pi could not use is reported. */
function disabledEntries(settings: Settings, scope: PluginScope, diagnostics: PluginDiagnostic[], into: Set<string>): void {
  for (const item of Array.isArray(settings.packages) ? (settings.packages as unknown[]) : []) {
    const source = typeof item === "string" ? item : isRecord(item) && typeof item.source === "string" ? item.source : undefined;
    if (source === undefined || source === "" || CONTROL.test(source)) {
      diagnostics.push({ type: "warning", message: `A ${scope} package entry is not a usable source.` });
    } else if (isDisabledEntry(item)) into.add(key(scope, source));
  }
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
    const disabled = new Set<string>();
    disabledEntries(await this.settings(globalSettingsPath(config.piAgentDir), diagnostics), "global", diagnostics, disabled);
    if (trusted) disabledEntries(await this.settings(projectSettingsPath(cwd), diagnostics), "project", diagnostics, disabled);
    const resolved = await piResources(processes, { cwd, trusted });

    const byPackage = new Map<string, ResolvedResourceView[]>();
    for (const resource of resolved.resources) {
      if (resource.origin !== "package" || !resource.enabled) continue;
      const k = key(scopeOf(resource.scope), resource.source);
      byPackage.set(k, [...(byPackage.get(k) ?? []), resource]);
    }
    const totals = emptyCounts();
    const packages: PluginPackageInfo[] = [];
    for (const entry of resolved.packages) {
      const scope = scopeOf(entry.scope);
      const path = entry.installedPath;
      const counts = emptyCounts();
      const resources = [];
      const root = path && (await stat(path).then((s) => s.isDirectory(), () => false)) ? path : path && dirname(path);
      for (const resource of byPackage.get(key(scope, entry.source)) ?? []) {
        counts[resource.type] += 1;
        totals[resource.type] += 1;
        resources.push(resourceInfo(resource.path, resource.type, root || dirname(resource.path)));
      }
      if (!path) diagnostics.push({ type: "warning", source: entry.source, message: "Configured package path was not found." });
      const off = disabled.has(key(scope, entry.source));
      const total = counts.extensions + counts.skills + counts.prompts + counts.themes;
      packages.push({
        source: entry.source,
        scope,
        canCheckForUpdates: isSourceCheckable(entry.source),
        filtered: entry.filtered,
        disabled: off,
        ...(path ? { installedPath: path } : {}),
        ...(path ? await readPackageJson(path) : {}),
        ...(configuredVersion(entry.source) ? { configuredVersion: configuredVersion(entry.source) } : {}),
        counts,
        resources,
        status: off ? "disabled" : total > 0 ? "loaded" : path ? "installed" : "missing",
      });
    }

    // Top-level extensions: discovered in the extensions folders or listed in the settings (built-ins are not files).
    const standalone = resolved.resources
      .filter((r) => r.type === "extensions" && r.origin === "top-level" && r.source !== "builtin" && r.scope !== "temporary")
      .map((r) => {
        const scope = scopeOf(r.scope);
        const base = scope === "global" ? config.piAgentDir : join(cwd, ".pi");
        return { ...resourceInfo(r.path, "extensions", base), kind: "extension" as const, scope, enabled: r.enabled };
      });
    totals.extensions += standalone.filter((e) => e.enabled).length;

    return { packages, standaloneExtensions: standalone, totals, diagnostics, projectResourcesLoaded: trusted };
  }
}
