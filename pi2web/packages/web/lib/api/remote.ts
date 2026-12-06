// Settings › Remote's requests to /api/remote: the overview, orchestrator
// settings, invitations, the paired PCs (models, updates, pi commands) and
// WireGuard, plus the URLs the page links to (scripts, the wg-quick file).
import type { ModelMode, RemoteSettings, RemoteView, WireGuardPeer, WireGuardSettings } from "../settings/remote";
import { jsonRequest, readJsonOrThrow, seg } from "./http";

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
  send<MaintenanceOutput>(`/api/remote/devices/${seg(id)}/pi`, "POST", source ? { command, source } : { command });

export const updateDevice = (id: string, target: "runner" | "pi") => send<MaintenanceOutput>(`/api/remote/devices/${seg(id)}/update`, "POST", { target });

export interface CreatedInvitation {
  id: string;
  invitation: string;
  expiresAt: string;
}

/** One change; its JSON answer, or the route's error thrown. */
const send = async <T>(url: string, method: "POST" | "PUT" | "DELETE", body?: unknown): Promise<T> =>
  readJsonOrThrow<T>(await fetch(url, body === undefined ? { method } : jsonRequest(method, body)));

export async function readRemote(signal?: AbortSignal): Promise<RemoteView> {
  return readJsonOrThrow<RemoteView>(await fetch("/api/remote", { cache: "no-store", signal }));
}

export const saveRemoteSettings = (settings: RemoteSettings) => send<RemoteView>("/api/remote/settings", "PUT", settings);

export const createInvitation = () => send<CreatedInvitation>("/api/remote/invitations", "POST", {});

export const revokeInvitation = (id: string) => send<unknown>(`/api/remote/invitations/${seg(id)}`, "DELETE");

export const confirmInvitation = (id: string) => send<{ deviceId: string }>(`/api/remote/invitations/${seg(id)}/confirm`, "POST", {});

export const rejectInvitation = (id: string) => send<unknown>(`/api/remote/invitations/${seg(id)}/reject`, "POST", {});

export const setDeviceModels = (id: string, mode: ModelMode) => send<RemoteView>(`/api/remote/devices/${seg(id)}/models`, "PUT", { mode });

export const setDeviceBudget = (id: string, budget: number | null) => send<RemoteView>(`/api/remote/devices/${seg(id)}/budget`, "PUT", { budget });

export const saveWireGuard = (settings: WireGuardSettings) => send<RemoteView>("/api/remote/wireguard", "PUT", settings);

export const addWireGuardPeer = (name: string, publicKey: string) => send<{ peer: WireGuardPeer; line: string }>("/api/remote/wireguard/peers", "POST", { name, publicKey });

export const removeWireGuardPeer = (id: string) => send<unknown>(`/api/remote/wireguard/peers/${seg(id)}`, "DELETE");

export const wireGuardSetupLine = async (id: string) => readJsonOrThrow<{ line: string }>(await fetch(`/api/remote/wireguard/peers/${seg(id)}/setup`));

/** This machine's wg-quick file (it holds the orchestrator's WireGuard private key). */
export const WIREGUARD_CONFIG_URL = "/api/remote/wireguard/config";

export const revokeDevice = (id: string) => send<unknown>(`/api/remote/devices/${seg(id)}/revoke`, "POST", {});
