// Settings › Plugins: pi packages and standalone extensions.
import type { PluginsBulkResponse, PluginsResponse, PluginUpdateResult } from "../api-types";
import { jsonRequest, readJsonOrThrow } from "./http";

export async function readPlugins(cwd: string): Promise<PluginsResponse> {
  return readJsonOrThrow<PluginsResponse>(await fetch(`/api/plugins?cwd=${encodeURIComponent(cwd)}`));
}

/** One change (`install`, `remove`, `enable`, `disable`, `update` …); answers the new list. */
export async function changePlugins(body: { action: string; cwd: string; source?: string; scope?: string }): Promise<PluginsResponse> {
  return readJsonOrThrow<PluginsResponse>(await fetch("/api/plugins", jsonRequest("POST", body)));
}

/** The same change for many packages; each one's outcome in `results`. */
export async function changePluginsMany(action: string, cwd: string, packages: { source: string; scope: string }[]): Promise<PluginsBulkResponse> {
  const response = await fetch("/api/plugins", jsonRequest("POST", { action, cwd, packages }));
  const next = await readJsonOrThrow<Partial<PluginsBulkResponse>>(response);
  if (!next.results) throw new Error(`HTTP ${response.status}`);
  return next as PluginsBulkResponse;
}

/** Update checks: one package's, or every installed one's when `source` is left out. */
export async function checkPluginUpdates(cwd: string, source?: string, scope?: string): Promise<PluginUpdateResult[]> {
  const data = await readJsonOrThrow<{ updates?: PluginUpdateResult[] }>(await fetch("/api/plugins/check", jsonRequest("POST", { cwd, source, scope })));
  return data.updates ?? [];
}
