// The push when a session's run ends the user's task: what reaches a closed
// tab or a phone (the sound and the page's own notification are the web app's).
import { getState } from "@pi2web/pi-rpc";
import type { ServerContext, SessionProcess } from "@pi2web/server";
import type { PushNotifier } from "./push-notifier.ts";

/** Relations whose runs are part of another task: their end is announced there, if at all (ABWEICHUNGEN T10.1/6). */
const QUIET_RELATIONS = new Set(["side", "subagent", "workflow", "builder"]);
const NAME_TIMEOUT_MS = 3_000;

/**
 * Whether the end of a run is the end of the user's task: not stopped, not a
 * side chat, subagent, workflow or builder session, and no subagent of the session is
 * still at work (each report starts another run; the last one ends the task).
 */
export function announcesCompletion(ctx: ServerContext, proc: SessionProcess, event: Readonly<Record<string, unknown>>): boolean {
  if (event.aborted === true || (proc.relation !== undefined && QUIET_RELATIONS.has(proc.relation))) return false;
  if (ctx.processes.get(proc.sessionId) !== proc) return false;
  return !ctx.processes.activeSubagents().some((run) => run.parentSessionId === proc.sessionId);
}

/** Watches every session's runs and pushes when one ends the user's task. */
export function pushOnCompletion(ctx: ServerContext, notifier: PushNotifier): void {
  ctx.processes.onStart((proc) => {
    proc.client.onEvent((event) => {
      if (event.type !== "agent_settled" || !announcesCompletion(ctx, proc, event)) return;
      void announce(ctx, notifier, proc);
    });
  });
}

async function announce(ctx: ServerContext, notifier: PushNotifier, proc: SessionProcess): Promise<void> {
  try {
    if ((await notifier.count()) === 0) return;
    const name = await getState(proc.client, { timeoutMs: NAME_TIMEOUT_MS }).then((state) => state.sessionName, () => undefined);
    await notifier.sessionComplete(proc.sessionId, name);
  } catch {
    ctx.log.warn("Push: the completion push could not be sent.");
  }
}
