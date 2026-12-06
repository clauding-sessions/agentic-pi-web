// A session's sandbox choice, kept as a custom entry in its own file (like the
// tool preset, `pi-web:tool-selection`): the newest valid entry wins. Shared by
// the bridge, which applies it inside pi, and the server, which shows it.
// Besides on/off and the network, a session may grant folders of its own
// (T8.1/9), on top of Settings › Sandbox's; the same policy protects them.
import type { SandboxFolder } from "./policy.ts";

export const SANDBOX_TYPE = "pi2web:sandbox";
export const MAX_SESSION_FOLDERS = 20;

export interface SandboxSetting {
  enabled: boolean;
  /** Whether sandboxed commands may use the network. */
  network: boolean;
  /** Folders granted for this session only (plain absolute paths); none when left out. */
  folders?: SandboxFolder[];
}

export const SANDBOX_OFF: SandboxSetting = { enabled: false, network: true };

// eslint-disable-next-line no-control-regex -- a path with one cannot be bound or shown safely
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A session's folders, or undefined when one is not a plain absolute path with read or write access. */
export function parseSessionFolders(value: unknown): SandboxFolder[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_SESSION_FOLDERS) return undefined;
  const folders: SandboxFolder[] = [];
  for (const item of value as unknown[]) {
    const f = item as { path?: unknown; access?: unknown } | undefined;
    if (typeof f?.path !== "string" || !f.path.startsWith("/") || f.path.length > 4096 || CONTROL.test(f.path)) return undefined;
    if (f.access !== "read" && f.access !== "write") return undefined;
    folders.push({ path: f.path, access: f.access });
  }
  return folders;
}

/** One entry's setting, or undefined when it is not a valid one. */
export function parseSandboxSetting(data: unknown): SandboxSetting | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const v = data as { version?: unknown; enabled?: unknown; network?: unknown; folders?: unknown };
  if (v.version !== 1 || typeof v.enabled !== "boolean" || typeof v.network !== "boolean") return undefined;
  if (v.folders === undefined) return { enabled: v.enabled, network: v.network };
  const folders = parseSessionFolders(v.folders);
  if (!folders) return undefined;
  return { enabled: v.enabled, network: v.network, ...(folders.length ? { folders } : {}) };
}

/** The setting the newest valid entry gives; off when there is none. */
export function latestSandboxSetting(entries: readonly unknown[]): SandboxSetting {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as { type?: unknown; customType?: unknown; data?: unknown } | undefined;
    if (entry?.type !== "custom" || entry.customType !== SANDBOX_TYPE) continue;
    const setting = parseSandboxSetting(entry.data);
    if (setting) return setting;
  }
  return SANDBOX_OFF;
}

export const sandboxEntryData = ({ enabled, network, folders }: SandboxSetting) => ({ version: 1 as const, enabled, network, ...(folders?.length ? { folders } : {}) });
