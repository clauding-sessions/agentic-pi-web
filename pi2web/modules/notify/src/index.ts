// Web push (T10.1, PLAN §8 E44): the browser subscribes once notifications
// are allowed, and the server pushes when a session's run ends and for
// workflows (Pi Notify, error workflows, approvals; handed over in
// src/modules.ts). The sound and the page's own notification are the web
// app's; this is what reaches a closed tab or a phone.
//   GET  /api/push/config     { publicKey }  the VAPID key for PushManager.subscribe
//   POST /api/push/subscribe  { subscription: { endpoint, keys }, locale? }  add or renew (S12: push services only)
import { getState } from "@pi2web/pi-rpc";
import { fail, readJson, type P2wModule, type ServerContext, type SessionProcess } from "@pi2web/server";
import { z } from "zod";
import { PushNotifier, PushRefusal, type PushSender } from "./notifier.ts";

export { PushNotifier, PushRefusal, fitPayload, type PushPayload, type PushSender } from "./notifier.ts";
export { checkEndpoint } from "./endpoints.ts";

const SubscribeBody = z.object({
  subscription: z.object({
    endpoint: z.string().max(2048),
    keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  }),
  locale: z.string().max(20).optional(),
});

/** Relations whose runs are part of another task: their end is announced there, if at all (as Pi Web). */
const QUIET_RELATIONS = new Set(["side", "subagent", "workflow", "builder"]);
const NAME_TIMEOUT_MS = 3_000;

const notifiers = new WeakMap<ServerContext, PushNotifier>();

/** The server's one notifier (its state lives in the state directory); `send` replaces the network in tests. */
export function pushNotifier(ctx: ServerContext, send?: PushSender): PushNotifier {
  let notifier = notifiers.get(ctx);
  if (!notifier) {
    notifier = new PushNotifier({
      stateDir: ctx.config.stateDir,
      subject: ctx.config.push.subject,
      extraHosts: ctx.config.push.extraHosts,
      warn: (message) => ctx.log.warn(message),
      ...(send ? { send } : {}),
    });
    notifiers.set(ctx, notifier);
  }
  return notifier;
}

/**
 * Whether the end of a run is the end of the user's task: not stopped, not a
 * side chat, subagent or workflow session, and no subagent of the session is
 * still at work (each report starts another run; the last one ends the task).
 */
export function announcesCompletion(ctx: ServerContext, proc: SessionProcess, event: Readonly<Record<string, unknown>>): boolean {
  if (event.aborted === true || (proc.relation !== undefined && QUIET_RELATIONS.has(proc.relation))) return false;
  if (ctx.processes.get(proc.sessionId) !== proc) return false;
  return !ctx.processes.activeSubagents().some((run) => run.parentSessionId === proc.sessionId);
}

export function createNotifyModule(options: { send?: PushSender } = {}): P2wModule {
  return {
    name: "notify",
    routes(app, ctx) {
      const notifier = pushNotifier(ctx, options.send);
      ctx.processes.onStart((proc) => {
        proc.client.onEvent((event) => {
          if (event.type !== "agent_settled" || !announcesCompletion(ctx, proc, event)) return;
          void announce(ctx, notifier, proc);
        });
      });

      app.get("/api/push/config", async (c) => c.json({ publicKey: await notifier.publicKey() }));
      app.post("/api/push/subscribe", async (c) => {
        const { subscription, locale } = await readJson(c, SubscribeBody);
        try {
          await notifier.subscribe({ ...subscription, locale });
        } catch (error) {
          if (error instanceof PushRefusal) fail(400, error.message);
          throw error;
        }
        return c.json({ ok: true });
      });
    },
  };
}

async function announce(ctx: ServerContext, notifier: PushNotifier, proc: SessionProcess): Promise<void> {
  try {
    if ((await notifier.count()) === 0) return;
    const sessionId = proc.sessionId;
    const name = await getState(proc.client, { timeoutMs: NAME_TIMEOUT_MS }).then((state) => state.sessionName, () => undefined);
    await notifier.sessionComplete(sessionId, name);
  } catch {
    ctx.log.warn("Push: the completion push could not be sent.");
  }
}

export const notifyModule: P2wModule = createNotifyModule();
