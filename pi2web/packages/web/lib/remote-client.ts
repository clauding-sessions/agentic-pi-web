// Settings › Remote (T12.2, T12.4): orchestrator mode, invitations and the
// paired PCs, read from and written to /api/remote. Folders and rights of a
// PC are set on that PC only (PLAN E48); here they are shown.
import { readJsonOrThrow } from "./fetch-json";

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
  sessions: number;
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
}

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
