// pi's own fork and clone (docs/rpc-commands.md): pi copies the session into a
// new one and switches its process to the copy, as /fork and /clone do in its
// TUI. The process then serves the copy (ProcessManager.replaceSession), the
// pages of the source reconnect to a pi of their own, and the page that asked
// moves to the copy. A copy made before the first message is not written
// until its first message, like any new session, so the process must stay.
import { existsSync } from "node:fs";
import { RpcCommandError } from "@pi2web/pi-rpc";
import type { SessionInfo } from "@pi2web/bridge";
import { fail, type ProcessManager, type SessionProcess } from "@pi2web/server";
import { z } from "zod";
import type { SessionAdapter } from "./session-adapter.ts";
import { EntryIdSchema, SessionIdSchema } from "./schemas.ts";

export const ForkCommandSchema = z.object({ type: z.literal("fork"), entryId: EntryIdSchema });
/** `leafId`: the branch the page shows; pi clones the branch it is on, so the two must agree. */
export const CloneCommandSchema = z.object({ type: z.literal("clone"), leafId: EntryIdSchema.nullable().optional() });

export type CopyCommand = z.infer<typeof ForkCommandSchema> | z.infer<typeof CloneCommandSchema>;

export interface CopyResult {
  cancelled: boolean;
  /** A `session_before_fork` handler said no (the composer then says nothing more, as pi's /clone). */
  byExtension?: boolean;
  newSessionId?: string;
  /** Fork only: the text of the message forked from, for the copy's composer. */
  text?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Forks or clones the session `adapter` serves. Refused while it works: pi's
 * fork stops a run first (its teardown aborts), and that is not what a click
 * on an earlier message means.
 */
export async function copySession(adapter: SessionAdapter, processes: ProcessManager, command: CopyCommand): Promise<CopyResult> {
  const proc = adapter.proc;
  if (proc.busy || adapter.liveState().isBashRunning) fail(409, "Wait for the current response to finish before copying the session.");
  return adapter.exclusive(async () => {
    if (command.type === "clone") {
      const refused = await cloneRefusal(proc, command.leafId);
      if (refused) return refused;
    }
    const previousId = proc.sessionId;
    try {
      const data = await proc.client.request(
        command.type === "fork" ? { type: "fork", entryId: command.entryId } : { type: "clone" },
        // A `session_before_fork` handler may ask the user first.
        { timeoutMs: 0 },
      );
      if (isRecord(data) && data.cancelled === true) return { cancelled: true, ...(command.type === "clone" ? { byExtension: true } : {}) };
      const text = command.type === "fork" && isRecord(data) && typeof data.text === "string" ? data.text : undefined;
      const newSessionId = await followSwitch(adapter, processes);
      if (newSessionId === previousId) throw new Error("pi did not switch to the copy");
      return { cancelled: false, newSessionId, ...(text !== undefined ? { text } : {}) };
    } catch (error) {
      // pi may have switched before it failed (the copy's runtime would not start).
      await followSwitch(adapter, processes).catch(() => undefined);
      throw error;
    }
  });
}

/**
 * Asks pi which session its process serves now and, when that changed, moves
 * the process there; answers the id. The source's pages leave.
 */
async function followSwitch(adapter: SessionAdapter, processes: ProcessManager): Promise<string> {
  const proc = adapter.proc;
  const state = await proc.client.request({ type: "get_state" }, { timeoutMs: 10_000 });
  const id = SessionIdSchema.safeParse(isRecord(state) ? state.sessionId : undefined);
  if (!id.success) throw new Error("pi named no valid session id");
  if (id.data === proc.sessionId) return id.data;
  const file = isRecord(state) && typeof state.sessionFile === "string" ? state.sessionFile : undefined;
  processes.replaceSession(proc, id.data, file);
  adapter.detachPages();
  return id.data;
}

/**
 * An extension command switched pi to another session (`ctx.newSession`,
 * `ctx.switchSession`, `ctx.fork`), which pi's RPC mode does not report; the
 * bridge does. As after a fork, the process now serves the other session and
 * the old one's pages reconnect to a pi of their own. A switch to a session
 * another process serves would put two pi on one file: that pi is stopped.
 * During a page's own fork or clone this finds the switch done or does it
 * first; followSwitch then finds nothing left to do.
 */
export function followExtensionSwitch(adapter: SessionAdapter, processes: ProcessManager, session: SessionInfo, warn: (message: string) => void): void {
  const proc = adapter.proc;
  const id = SessionIdSchema.safeParse(session.sessionId);
  if (!id.success || id.data === proc.sessionId || proc.closing) return;
  try {
    processes.replaceSession(proc, id.data, session.sessionFile);
  } catch {
    warn(`pi for session ${proc.sessionId} switched to a session that is open elsewhere; stopping it`);
    void processes.close(proc.sessionId);
    return;
  }
  adapter.detachPages();
}

/**
 * Pi Web's checks before a clone: nothing to copy until the session has been
 * written (pi writes it with its first reply), and only the branch pi is on,
 * since RPC cannot move pi's leaf (that is T7.2's bridge command).
 */
async function cloneRefusal(proc: SessionProcess, leafId: string | null | undefined): Promise<CopyResult | undefined> {
  if (!proc.sessionFile || !existsSync(proc.sessionFile)) return { cancelled: true };
  if (!leafId) return undefined;
  let piLeaf: unknown;
  try {
    // Only the entries after the page's leaf cross the pipe; none when it is pi's.
    const data = await proc.client.request({ type: "get_entries", since: leafId }, { timeoutMs: 10_000 });
    piLeaf = isRecord(data) ? data.leafId : undefined;
  } catch (error) {
    // pi does not know the entry the page named.
    if (error instanceof RpcCommandError) fail(409, "The branch shown is not in this session.");
    throw error;
  }
  if (leafId !== piLeaf) fail(409, "Only the branch the session is on can be cloned. Fork from a message to copy this one.");
  return undefined;
}
