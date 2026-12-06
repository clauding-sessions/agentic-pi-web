// Settings › Remote (T12.2, T12.4, T12.6, T12.7): orchestrator mode, invitations,
// the paired PCs (their LLM credentials and cost, pi and runner updates) and
// WireGuard, as /api/remote answers them (lib/api/remote.ts), and what the page
// derives from them. Folders and rights of a PC are set on that PC only
// (PLAN E48); here they are shown.
import { formatCostShort } from "../sessions/session-stats-format";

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
  /** The monthly budget for the orchestrator's models, null for none (T11.1/6). */
  budget: number | null;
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

/**
 * The invitation goes in on stdin (`printf` is a shell builtin), never as an
 * argument: the process list of the PC would show it while pairing runs.
 */
const piped = (invitation: string) => `printf '%s\\n' '${invitation.replace(/'/g, "")}' |`;

/** The command that pairs a PC where the runner is installed. */
export const pairCommand = (invitation: string) => `${piped(invitation)} pi2web-runner pair --folder <folder>`;

/** The command that installs the runner on a new PC and pairs it. */
export const installCommand = (invitation: string) => `${piped(invitation)} sh install-runner.sh --folder <folder>`;

/** The runner command that sets up a PC's side of the tunnel. */
export const wireGuardSetupCommand = (line: string) => `pi2web-runner wireguard setup ${line}`;

/** "$1.20 · 12 requests" for the orchestrator's models this month; null when it used none. */
export function usageSummary(usage: MonthUsage, requests: (count: number) => string): string | null {
  if (usage.requests === 0) return null;
  return `${formatCostShort(usage.cost) ?? "$0.00"} · ${requests(usage.requests)}`;
}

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
/** The highest budget the orchestrator accepts. */
export const MAX_BUDGET = 1_000_000;

/** A budget field: null when empty (no budget), undefined when it is not a positive amount. */
export function parseBudget(value: string): number | null | undefined {
  const text = value.trim().replace(",", ".");
  if (!text) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return undefined;
  const budget = Number(text);
  return budget > 0 && budget <= MAX_BUDGET ? budget : undefined;
}

/** The month's cost has reached the budget: the orchestrator refuses the PC's model requests. */
export const budgetReached = (device: Pick<RemoteDevice, "budget" | "usage">) => device.budget !== null && device.usage.month.cost >= device.budget;

export function parsePort(value: string): number | null {
  if (!/^\d{1,5}$/.test(value.trim())) return null;
  const port = Number(value);
  return port <= 65_535 ? port : null;
}
