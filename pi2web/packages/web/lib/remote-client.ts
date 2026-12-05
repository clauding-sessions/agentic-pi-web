// Settings › Remote (T12.2, T12.4, T12.6, T12.7): orchestrator mode, invitations,
// the paired PCs (their LLM credentials and cost, pi and runner updates) and WireGuard, read from
// and written to /api/remote. Folders and rights of a
// PC are set on that PC only (PLAN E48); here they are shown.
import { readJsonOrThrow } from "./fetch-json";
import { formatCostShort } from "./session-stats-format";

export interface RemoteSettings {
  enabled: boolean;
  host: string;
  port: number;
  pairingPort: number;
}

export type InvitationState = "open" | "claimed" | "paired" | "rejected" | "expired" | "revoked" | "void";

export interface RemoteInvitation {
  id: string;
  createdAt: string;
  expiresAt: string;
  state: InvitationState;
  pending?: { name: string; verification: string; address: string };
  deviceId?: string;
}

export interface RemoteRunner {
  software: string;
  pi: string | null;
  platform: string;
  folders: string[];
  rights: { sandbox: boolean; approvals: boolean; maintenance: boolean } | null;
  /** How the runner is installed (protocol 1.4): only an installed copy under a service updates itself. */
  install: { installed: boolean; service: boolean; failedUpdate: string | null } | null;
  sessions: number;
}

export type ModelMode = "own" | "orchestrator";

export interface MonthUsage {
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

export interface RemoteDevice {
  id: string;
  name: string;
  state: "active" | "revoked";
  pairedAt: string;
  revokedAt: string | null;
  lastSeenAt: string | null;
  certificateExpires: string | null;
  online: boolean;
  runner: RemoteRunner | null;
  /** Whose LLM credentials its sessions use (T12.6). */
  models: ModelMode;
  /** What the orchestrator's models cost for it: this month and in all. */
  usage: { month: MonthUsage; total: MonthUsage };
}

export interface WireGuardPeer {
  id: string;
  name: string;
  publicKey: string;
  address: string;
  deviceId: string | null;
  createdAt: string;
}

export interface WireGuardView {
  enabled: boolean;
  network: string;
  listenPort: number;
  endpoint: string;
  /** The orchestrator's tunnel address while WireGuard is on. */
  address: string | null;
  publicKey: string | null;
  /** The remote listener is bound to the tunnel address too (the tunnel is up). */
  listening: boolean;
  peers: WireGuardPeer[];
}

export interface WireGuardSettings {
  enabled: boolean;
  network: string;
  listenPort: number;
  endpoint: string;
}

export interface RemoteView {
  settings: RemoteSettings;
  listening: { host: string; port: number } | null;
  pairing: boolean;
  problem: string | null;
  pins: string[];
  addresses: string[];
  devices: RemoteDevice[];
  invitations: RemoteInvitation[];
  wireguard: WireGuardView;
  /** What the maintenance scripts install: this orchestrator's runner and pi (T12.7). */
  maintenance: { runner: string | null; pi: string | null };
}

export type PiCommand = "list" | "install" | "remove" | "update";

export interface MaintenanceOutput {
  exitCode: number;
  output: string;
  truncated: boolean;
  restart?: boolean;
  version?: string;
}

export const SCRIPT_URL = (name: "install-runner.sh" | "update-runner.sh" | "update-pi.sh") => `/api/remote/scripts/${name}`;
export const runPiCommand = (id: string, command: PiCommand, source?: string) =>
  send<MaintenanceOutput>(`/api/remote/devices/${encodeURIComponent(id)}/pi`, "POST", source ? { command, source } : { command });
export const updateDevice = (id: string, target: "runner" | "pi") => send<MaintenanceOutput>(`/api/remote/devices/${encodeURIComponent(id)}/update`, "POST", { target });

/** What differs from what this orchestrator offers: the runner, pi; and whether the PC can update itself. */
export function maintenanceState(runner: RemoteRunner, offer: RemoteView["maintenance"]) {
  const remote = runner.rights?.maintenance === true && runner.install !== null;
  return {
    runnerBehind: offer.runner !== null && runner.software !== offer.runner,
    piBehind: offer.pi !== null && runner.pi !== offer.pi,
    remote,
    runnerSelf: remote && runner.install?.installed === true && runner.install.service,
  };
}

/** The command that installs the runner on a new PC and pairs it. */
export const installCommand = (invitation: string) => `sh install-runner.sh ${invitation} --folder <folder>`;

export interface CreatedInvitation {
  id: string;
  invitation: string;
  expiresAt: string;
}

const send = async <T>(url: string, method: string, body?: unknown): Promise<T> =>
  readJsonOrThrow<T>(
    await fetch(url, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    }),
  );

export async function fetchRemote(signal?: AbortSignal): Promise<RemoteView> {
  return readJsonOrThrow<RemoteView>(await fetch("/api/remote", { cache: "no-store", signal }));
}

export const saveRemoteSettings = (settings: RemoteSettings) => send<RemoteView>("/api/remote/settings", "PUT", settings);
export const createInvitation = () => send<CreatedInvitation>("/api/remote/invitations", "POST", {});
export const revokeInvitation = (id: string) => send<unknown>(`/api/remote/invitations/${encodeURIComponent(id)}`, "DELETE");
export const confirmInvitation = (id: string) => send<{ deviceId: string }>(`/api/remote/invitations/${encodeURIComponent(id)}/confirm`, "POST", {});
export const rejectInvitation = (id: string) => send<unknown>(`/api/remote/invitations/${encodeURIComponent(id)}/reject`, "POST", {});
export const setDeviceModels = (id: string, mode: ModelMode) => send<RemoteView>(`/api/remote/devices/${encodeURIComponent(id)}/models`, "PUT", { mode });
export const saveWireGuard = (settings: WireGuardSettings) => send<RemoteView>("/api/remote/wireguard", "PUT", settings);
export const addWireGuardPeer = (name: string, publicKey: string) => send<{ peer: WireGuardPeer; line: string }>("/api/remote/wireguard/peers", "POST", { name, publicKey });
export const removeWireGuardPeer = (id: string) => send<unknown>(`/api/remote/wireguard/peers/${encodeURIComponent(id)}`, "DELETE");
export const wireGuardSetupLine = (id: string) => send<{ line: string }>(`/api/remote/wireguard/peers/${encodeURIComponent(id)}/setup`, "GET");
/** This machine's wg-quick file (it holds the orchestrator's WireGuard private key). */
export const WIREGUARD_CONFIG_URL = "/api/remote/wireguard/config";

/** The runner command that sets up a PC's side of the tunnel. */
export const wireGuardSetupCommand = (line: string) => `pi2web-runner wireguard setup ${line}`;

/** "$1.20 · 12 requests" for the orchestrator's models this month; null when it used none. */
export function usageSummary(usage: MonthUsage, requests: (count: number) => string): string | null {
  if (usage.requests === 0) return null;
  return `${formatCostShort(usage.cost) ?? "$0.00"} · ${requests(usage.requests)}`;
}

export const revokeDevice = (id: string) => send<unknown>(`/api/remote/devices/${encodeURIComponent(id)}/revoke`, "POST", {});

/** Invitations still in play: waiting for a PC, or a PC waiting for confirmation (first). */
export function liveInvitations(invitations: readonly RemoteInvitation[]): RemoteInvitation[] {
  return invitations
    .filter((invitation) => invitation.state === "open" || invitation.state === "claimed")
    .sort((a, b) => Number(b.state === "claimed") - Number(a.state === "claimed") || b.createdAt.localeCompare(a.createdAt));
}

/** Active PCs first (online before offline, then by name), revoked ones after. */
export function sortedDevices(devices: readonly RemoteDevice[]): RemoteDevice[] {
  const rank = (device: RemoteDevice) => (device.state === "revoked" ? 2 : device.online ? 0 : 1);
  return [...devices].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** The eight-digit verification code in two groups, as the runner shows it. */
export function verificationGroups(code: string): string {
  return /^\d{8}$/.test(code) ? `${code.slice(0, 4)} ${code.slice(4)}` : code;
}

/** Whole days until `iso`, never below 0; null without a date. */
export function daysLeft(iso: string | null, now = Date.now()): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : Math.max(0, Math.floor((at - now) / 86_400_000));
}

/** The port fields' values, or null when one is not a port (0 lets the system choose). */
export function parsePort(value: string): number | null {
  if (!/^\d{1,5}$/.test(value.trim())) return null;
  const port = Number(value);
  return port <= 65_535 ? port : null;
}
