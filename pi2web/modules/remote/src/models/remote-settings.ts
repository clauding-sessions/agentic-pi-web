// Settings › Remote: orchestrator mode (off from the start) and where its
// listeners bind. Kept in `<state>/remote/settings.json`; the keys, the
// device list and the audit log live beside it, created only once the mode
// is first turned on.
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { checkListenAddress, readJsonFile, writeJsonFile } from "@pi2web/remote-tls";
import { z } from "zod";

export const DEFAULT_REMOTE_PORT = 31417;
export const DEFAULT_PAIRING_PORT = 31418;

const Port = z.number().int().min(0).max(65535);

export const RemoteSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  /** A LAN or WireGuard address of this machine; empty until chosen. */
  host: z.string().max(64),
  port: Port,
  pairingPort: Port,
});

export type RemoteSettings = z.infer<typeof RemoteSettingsSchema>;

export const DEFAULT_SETTINGS: RemoteSettings = { enabled: false, host: "", port: DEFAULT_REMOTE_PORT, pairingPort: DEFAULT_PAIRING_PORT };

export const remoteDir = (stateDir: string) => join(stateDir, "remote");
const settingsFile = (stateDir: string) => join(remoteDir(stateDir), "settings.json");

export function readSettings(stateDir: string): RemoteSettings {
  return readJsonFile(settingsFile(stateDir), RemoteSettingsSchema) ?? DEFAULT_SETTINGS;
}

export function writeSettings(stateDir: string, settings: RemoteSettings): void {
  writeJsonFile(settingsFile(stateDir), settings);
}

/** Why these settings cannot be used, or undefined. `taken`: the admin UI's and the public listener's ports. */
export function settingsProblem(settings: RemoteSettings, taken: number[]): string | undefined {
  if (!settings.enabled) return undefined;
  if (!settings.host) return "Choose the LAN or WireGuard address the remote listener binds to.";
  const address = checkListenAddress(settings.host);
  if (!address.ok) return address.message;
  for (const port of [settings.port, settings.pairingPort]) {
    if (port !== 0 && taken.includes(port)) return `Port ${port} is used by the web UI or the public listener.`;
  }
  if (settings.port !== 0 && settings.port === settings.pairingPort) return "The pairing port must differ from the remote port.";
  return undefined;
}

/** This machine's addresses the listener may bind to, for the address picker. */
export function candidateAddresses(): string[] {
  const found = new Set<string>();
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) if (!entry.internal && checkListenAddress(entry.address).ok) found.add(entry.address);
  }
  return [...found];
}
