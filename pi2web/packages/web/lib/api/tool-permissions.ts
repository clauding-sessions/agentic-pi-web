// Settings › Permissions: which tool calls pi may make without asking
// (GET/PUT /api/tool-permissions).
import { jsonRequest, readJsonOrThrow } from "./http";

export type PermissionAction = "allow" | "ask" | "deny";

export interface PermissionRule {
  tool: string;
  pattern?: string;
  action: PermissionAction;
  /** Only in sessions in this folder, below it, or in its worktrees; every project when left out. */
  project?: string;
}

export interface PermissionSettings {
  version: 1;
  enabled: boolean;
  defaultAction: "allow" | "ask";
  rules: PermissionRule[];
}

/** The saved settings, pi-web's defaults, and whether the file could not be read. */
export interface PermissionsResponse {
  settings: PermissionSettings;
  defaults: PermissionSettings;
  unreadable?: boolean;
}

export async function readToolPermissions(): Promise<PermissionsResponse> {
  return readJsonOrThrow<PermissionsResponse>(await fetch("/api/tool-permissions", { cache: "no-store" }));
}

/** Saves the settings; answers them as the server read them back. */
export async function saveToolPermissions(settings: PermissionSettings): Promise<PermissionsResponse> {
  return readJsonOrThrow<PermissionsResponse>(await fetch("/api/tool-permissions", jsonRequest("PUT", { settings })));
}
