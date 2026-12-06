// What the orchestrator reads of its paired PCs for the UI (protocol 1.2):
// their session lists (kept per device, so a PC out of reach still shows
// what it sent last), session files, put together from chunks, and since
// 1.5 the search through their sessions' messages. Everything
// a runner sends is display data in the remote namespace: ids and folders
// get the device's prefix, never a local meaning.
import { LIMITS, methodAvailable, type Method, type MethodParams, type MethodResult, type RemoteSessionSummary } from "@pi2web/remote-protocol";
import type { RemoteSearchResult, RemoteSessionRow } from "@pi2web/server";
import { parseRemoteSessionId, remotePath, remoteSessionId } from "@pi2web/shared/remote-ids";
import type { RemoteConnections } from "./connections.ts";

/** A session file larger than this is not read from the PC (the local # quote has the same cap). */
export const MAX_REMOTE_SESSION_BYTES = 64 * 1024 * 1024;
const LIST_TIMEOUT_MS = 15_000;
const READ_TIMEOUT_MS = 30_000;
/** The PC's search stops after 3 s; the rest is the network. */
const SEARCH_TIMEOUT_MS = 5_000;
/** A list younger than this is used as it is. */
const LIST_FRESH_MS = 3_000;

export interface PairedDevice {
  id: string;
  name: string;
}

export class RemoteReads {
  private readonly connections: RemoteConnections;
  private readonly devices: () => PairedDevice[];
  private readonly lists = new Map<string, { at: number; sessions: RemoteSessionSummary[] }>();

  constructor(connections: RemoteConnections, devices: () => PairedDevice[]) {
    this.connections = connections;
    this.devices = devices;
  }

  /** A request the device's runner understands, or undefined when it is away or older. */
  private async ask<M extends Method>(deviceId: string, method: M, params: MethodParams<M>, timeoutMs: number): Promise<MethodResult<M> | undefined> {
    const control = this.connections.control(deviceId);
    if (!control.online || !methodAvailable(method, control.minor)) return undefined;
    return control.request(method, params, timeoutMs);
  }

  /** The device's list changed: the next read asks it again (what it sent last stays for a PC out of reach). */
  invalidate(deviceId: string): void {
    const cached = this.lists.get(deviceId);
    if (cached) cached.at = 0;
  }

  async deviceSessions(deviceId: string): Promise<RemoteSessionSummary[]> {
    const cached = this.lists.get(deviceId);
    if (cached && Date.now() - cached.at < LIST_FRESH_MS) return cached.sessions;
    const listed = await this.ask(deviceId, "sessions.list", {}, LIST_TIMEOUT_MS).catch(() => undefined);
    if (!listed) return cached?.sessions ?? [];
    this.lists.set(deviceId, { at: Date.now(), sessions: listed.sessions });
    return listed.sessions;
  }

  async list(): Promise<RemoteSessionRow[]> {
    const devices = this.devices();
    for (const id of this.lists.keys()) if (!devices.some((d) => d.id === id)) this.lists.delete(id);
    const rows = await Promise.all(devices.map(async (device) => (await this.deviceSessions(device.id)).flatMap((s) => this.row(device, s))));
    return rows.flat();
  }

  private row(device: PairedDevice, session: RemoteSessionSummary): RemoteSessionRow[] {
    const id = remoteSessionId(device.id, session.sessionId);
    if (!id) return [];
    const parent = session.parentSessionId ? remoteSessionId(device.id, session.parentSessionId) : undefined;
    return [
      {
        id,
        cwd: remotePath(device.id, session.cwd),
        ...(session.name ? { name: session.name } : {}),
        created: session.created,
        modified: session.modified,
        messageCount: session.messageCount,
        firstMessage: session.firstMessage,
        ...(parent ? { parentSessionId: parent } : {}),
        remote: { deviceId: device.id, deviceName: device.name, online: this.connections.online(device.id) },
      },
    ];
  }

  /**
   * The search on every PC that can (1.5), at once; a PC that does not answer within the
   * search's own time is left out and the answer says it is incomplete. A hit whose session
   * is not in the PC's list (just made) is left out: the sidebar could not open it.
   */
  async search(query: string, signal?: AbortSignal): Promise<{ results: RemoteSearchResult[]; truncated: boolean }> {
    const answers = await Promise.all(
      this.devices().map(async (device) => {
        const control = this.connections.control(device.id);
        if (!control.online || !methodAvailable("sessions.search", control.minor)) return { device, found: undefined, missing: false };
        const found = await this.ask(device.id, "sessions.search", { query }, SEARCH_TIMEOUT_MS).catch(() => undefined);
        return { device, found, missing: found === undefined || signal?.aborted === true };
      }),
    );
    const results: RemoteSearchResult[] = [];
    let truncated = false;
    for (const { device, found, missing } of answers) {
      truncated ||= missing || found?.truncated === true;
      if (!found) continue;
      const listed = await this.deviceSessions(device.id);
      for (const hit of found.results) {
        const summary = listed.find((s) => s.sessionId === hit.sessionId);
        const session = summary ? this.row(device, summary)[0] : undefined;
        if (!session) continue;
        const { sessionId: _id, ...rest } = hit;
        results.push({ session, ...rest });
      }
    }
    return { results, truncated };
  }

  /** Where a session of the PC's list works, on the PC. */
  async sessionCwd(deviceId: string, sessionId: string): Promise<string | undefined> {
    const find = () => this.lists.get(deviceId)?.sessions.find((s) => s.sessionId === sessionId)?.cwd;
    return find() ?? (await this.deviceSessions(deviceId), find());
  }

  /** The session's file from its PC, chunk by chunk; undefined when the PC cannot give it. */
  async sessionFile(id: string): Promise<string | undefined> {
    const parsed = parseRemoteSessionId(id);
    if (!parsed || !this.devices().some((d) => d.id === parsed.deviceId)) return undefined;
    const chunks: Buffer[] = [];
    let offset = 0;
    try {
      for (;;) {
        const chunk = await this.ask(parsed.deviceId, "session.read", { sessionId: parsed.sessionId, offset }, READ_TIMEOUT_MS);
        if (!chunk) return undefined;
        const bytes = Buffer.from(chunk.data, "base64");
        if (chunk.size > MAX_REMOTE_SESSION_BYTES || offset + bytes.length > MAX_REMOTE_SESSION_BYTES) return undefined;
        chunks.push(bytes);
        offset += bytes.length;
        // A chunk that brings nothing ends it too: the file shrank while it was read.
        if (chunk.eof || bytes.length === 0 || bytes.length > LIMITS.readChunkBytes) break;
      }
    } catch {
      return undefined;
    }
    return Buffer.concat(chunks).toString("utf8");
  }
}
