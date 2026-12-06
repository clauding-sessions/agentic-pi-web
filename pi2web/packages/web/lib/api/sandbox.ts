// Settings › Sandbox's file (GET/PUT /api/sandbox/settings). A session's own
// choice goes through its agent commands (get_sandbox, set_sandbox).
import type { SandboxSettings, SandboxSettingsResponse } from "../settings/sandbox";
import { jsonRequest, readJsonOrThrow } from "./http";

export async function readSandboxSettings(signal?: AbortSignal): Promise<SandboxSettingsResponse> {
  return readJsonOrThrow<SandboxSettingsResponse>(await fetch("/api/sandbox/settings", { cache: "no-store", signal }));
}

export async function saveSandboxSettings(settings: SandboxSettings): Promise<SandboxSettingsResponse> {
  return readJsonOrThrow<SandboxSettingsResponse>(await fetch("/api/sandbox/settings", jsonRequest("PUT", { settings })));
}
