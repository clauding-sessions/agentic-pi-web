// Settings › Agents: subagent profiles and the built-in subagent switch.
import type { SubagentProfilesResponse, SubagentSettingsResponse } from "../api-types";
import type { SubagentProfile, SubagentScope, SubagentWritableScope } from "../agents/subagents";
import { jsonRequest, readJsonOrThrow } from "./http";

export async function readProfiles(cwd: string): Promise<SubagentProfile[]> {
  const data = await readJsonOrThrow<Partial<SubagentProfilesResponse>>(await fetch(`/api/subagents/profiles?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" }));
  return data.profiles ?? [];
}

async function savedProfile(response: Response): Promise<SubagentProfile> {
  const data = await readJsonOrThrow<{ profile?: SubagentProfile }>(response);
  if (!data.profile) throw new Error(`HTTP ${response.status}`);
  return data.profile;
}

export async function saveProfile(cwd: string, scope: SubagentWritableScope, profile: object): Promise<SubagentProfile> {
  return savedProfile(await fetch("/api/subagents/profiles", jsonRequest("PUT", { cwd, scope, profile })));
}

export async function setProfileEnabled(cwd: string, scope: SubagentScope, name: string, enabled: boolean): Promise<SubagentProfile> {
  return savedProfile(await fetch("/api/subagents/profiles", jsonRequest("PATCH", { cwd, scope, name, enabled })));
}

export async function deleteProfile(cwd: string, scope: SubagentScope, name: string): Promise<void> {
  await readJsonOrThrow(await fetch("/api/subagents/profiles", jsonRequest("DELETE", { cwd, scope, name })));
}

/** The answer, with the field the call is about checked: a body without it is no answer of this route. */
async function subagentSettings(response: Response, field: "enabled" | "maxConcurrent"): Promise<Partial<SubagentSettingsResponse>> {
  const data = await readJsonOrThrow<Partial<SubagentSettingsResponse>>(response);
  const valid = field === "enabled" ? typeof data.enabled === "boolean" : typeof data.maxConcurrent === "number";
  if (!valid) throw new Error(`HTTP ${response.status}`);
  return data;
}

export async function readSubagentSettings(signal: AbortSignal): Promise<Partial<SubagentSettingsResponse>> {
  return subagentSettings(await fetch("/api/subagents/settings", { cache: "no-store", signal }), "enabled");
}

/** Turns the built-in subagent on or off; answers the settings as saved. */
export async function setBuiltInSubagent(enabled: boolean): Promise<Partial<SubagentSettingsResponse>> {
  return subagentSettings(await fetch("/api/subagents/settings", jsonRequest("PUT", { enabled })), "enabled");
}

/** How many subagents run at once; answers the settings as saved. */
export async function setMaxConcurrentSubagents(maxConcurrent: number): Promise<Partial<SubagentSettingsResponse>> {
  return subagentSettings(await fetch("/api/subagents/settings", jsonRequest("PUT", { maxConcurrent })), "maxConcurrent");
}
