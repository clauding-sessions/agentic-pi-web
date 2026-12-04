// Open invitations, in memory only (a restart voids them, which is the safe
// way to fail). Each holds a hash of its one-time code, never the code. The
// rules (threat model §5.3): at most 10 minutes; single use; a code is
// compared in constant time; five wrong codes void every open invitation;
// a claimed invitation waits for the admin to confirm the verification code.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

export const INVITATION_MAX_MS = 10 * 60_000;
export const MAX_WRONG_CODES = 5;

export type InvitationState = "open" | "claimed" | "paired" | "rejected" | "expired" | "revoked" | "void";

/** What the pairing connection that claimed an invitation needs from the admin. */
export interface PendingPairing {
  name: string;
  /** The eight digits the remote PC shows too. */
  verification: string;
  address: string;
  /** Issues the certificate and answers the runner; the device id, or a message why not. */
  confirm(): { ok: true; deviceId: string } | { ok: false; message: string };
  /** Tells the runner no, with this reason; the connection closes. */
  refuse(reason: "rejected" | "expired"): void;
}

export interface InvitationView {
  id: string;
  createdAt: string;
  expiresAt: string;
  state: InvitationState;
  pending?: { name: string; verification: string; address: string };
  deviceId?: string;
}

interface Entry {
  id: string;
  codeHash: Buffer;
  createdAt: number;
  expiresAt: number;
  state: InvitationState;
  pending?: PendingPairing;
  deviceId?: string;
  wrongCodes: number;
  timer: NodeJS.Timeout;
}

const hashCode = (code: string) => createHash("sha256").update(code).digest();

export class InvitationBook {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  /** Called on every change: the pairing listener runs only while one is open. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  create(ttlMs: number = INVITATION_MAX_MS): { id: string; code: string; expiresAt: Date } {
    const ttl = Math.min(Math.max(ttlMs, 1_000), INVITATION_MAX_MS);
    const code = randomBytes(16).toString("base64url");
    const id = randomUUID();
    const createdAt = this.now();
    const entry: Entry = { id, codeHash: hashCode(code), createdAt, expiresAt: createdAt + ttl, state: "open", wrongCodes: 0, timer: setTimeout(() => this.expire(id), ttl) };
    entry.timer.unref();
    this.entries.set(id, entry);
    this.changed();
    return { id, code, expiresAt: new Date(entry.expiresAt) };
  }

  private expire(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || (entry.state !== "open" && entry.state !== "claimed")) return;
    const pending = entry.state === "claimed" ? entry.pending : undefined;
    this.end(entry, "expired");
    pending?.refuse("expired");
  }

  private end(entry: Entry, state: InvitationState): void {
    clearTimeout(entry.timer);
    entry.state = state;
    entry.pending = undefined;
    this.changed();
  }

  hasOpen(): boolean {
    const now = this.now();
    return [...this.entries.values()].some((entry) => entry.state === "open" && entry.expiresAt > now);
  }

  /**
   * The open invitation this code belongs to, or undefined. Every code is
   * compared with every open invitation, in constant time; a wrong code counts
   * against all of them, since nobody can tell which one it was aimed at.
   */
  match(code: string): { id: string } | undefined {
    const hash = hashCode(code);
    const now = this.now();
    const open = [...this.entries.values()].filter((entry) => entry.state === "open" && entry.expiresAt > now);
    let found: Entry | undefined;
    for (const entry of open) if (timingSafeEqual(entry.codeHash, hash)) found = entry;
    if (found) return { id: found.id };
    for (const entry of open) {
      entry.wrongCodes++;
      if (entry.wrongCodes >= MAX_WRONG_CODES) this.end(entry, "void");
    }
    return undefined;
  }

  /** Single use: the first connection with the right code takes the invitation. */
  claim(id: string, pending: PendingPairing): boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.state !== "open" || entry.expiresAt <= this.now()) return false;
    entry.state = "claimed";
    entry.pending = pending;
    this.changed();
    return true;
  }

  /** The pairing connection closed before the admin decided: the invitation is spent. */
  abandon(id: string): void {
    const entry = this.entries.get(id);
    if (entry?.state === "claimed") this.end(entry, "void");
  }

  /** Proof of possession failed after a right code: someone holds the code but not a sound runner. */
  spoil(id: string): void {
    const entry = this.entries.get(id);
    if (entry?.state === "open") this.end(entry, "void");
  }

  confirm(id: string): { ok: true; deviceId: string } | { ok: false; message: string } {
    const entry = this.entries.get(id);
    if (!entry?.pending || entry.state !== "claimed") return { ok: false, message: "No pairing waits for confirmation." };
    const result = entry.pending.confirm();
    if (result.ok) entry.deviceId = result.deviceId;
    this.end(entry, result.ok ? "paired" : "void");
    return result;
  }

  reject(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry?.pending || entry.state !== "claimed") return false;
    const pending = entry.pending;
    this.end(entry, "rejected");
    pending.refuse("rejected");
    return true;
  }

  revoke(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry || (entry.state !== "open" && entry.state !== "claimed")) return false;
    const pending = entry.pending;
    this.end(entry, "revoked");
    pending?.refuse("rejected");
    return true;
  }

  /** Invitations of the last hour, newest first. */
  list(): InvitationView[] {
    const cutoff = this.now() - 60 * 60_000;
    return [...this.entries.values()]
      .filter((entry) => entry.expiresAt > cutoff)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((entry) => ({
        id: entry.id,
        createdAt: new Date(entry.createdAt).toISOString(),
        expiresAt: new Date(entry.expiresAt).toISOString(),
        state: entry.state,
        ...(entry.pending ? { pending: { name: entry.pending.name, verification: entry.pending.verification, address: entry.pending.address } } : {}),
        ...(entry.deviceId ? { deviceId: entry.deviceId } : {}),
      }));
  }

  close(): void {
    for (const entry of this.entries.values()) clearTimeout(entry.timer);
    this.entries.clear();
  }
}
