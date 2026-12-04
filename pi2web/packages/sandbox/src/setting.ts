// A session's sandbox choice, kept as a custom entry in its own file (like the
// tool preset, `pi-web:tool-selection`): the newest valid entry wins. Shared by
// the bridge, which applies it inside pi, and the server, which shows it.

export const SANDBOX_TYPE = "pi2web:sandbox";

export interface SandboxSetting {
  enabled: boolean;
  /** Whether sandboxed commands may use the network. */
  network: boolean;
}

export const SANDBOX_OFF: SandboxSetting = { enabled: false, network: true };

/** One entry's setting, or undefined when it is not a valid one. */
export function parseSandboxSetting(data: unknown): SandboxSetting | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const v = data as { version?: unknown; enabled?: unknown; network?: unknown };
  if (v.version !== 1 || typeof v.enabled !== "boolean" || typeof v.network !== "boolean") return undefined;
  return { enabled: v.enabled, network: v.network };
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

export const sandboxEntryData = (setting: SandboxSetting): { version: 1; enabled: boolean; network: boolean } => ({ version: 1, ...setting });
