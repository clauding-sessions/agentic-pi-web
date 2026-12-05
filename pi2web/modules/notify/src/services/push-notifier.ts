// Sending pushes: one encrypted POST per subscribed browser, in parallel,
// each bounded in time, never following a redirect. A push service answering
// 404 or 410 says the subscription is gone; it is dropped (as Pi Web did).
// Endpoints are capability URLs: they are never logged.
import { checkEndpoint } from "./push-endpoints.ts";
import { PUSH_TEXTS, pushLocale, type PushLocale } from "../views/push-texts.ts";
import { MAX_SUBSCRIPTIONS, PushStore, type StoredSubscription } from "../models/push-store.ts";
import { MAX_PLAINTEXT_BYTES, encryptPayload, isSubscriptionKeys, vapidAuthorization, type SubscriptionKeys, type VapidKeys } from "../models/web-push.ts";
import type { ServerContext } from "@pi2web/server";

/** What the service worker shows (`public/sw.js`): title, body, the page to open, and a tag that replaces an earlier one. */
export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** One POST to a push service; resolves its status. */
export type PushSender = (request: { endpoint: string; headers: Record<string, string>; body: Uint8Array }) => Promise<number>;

/** Deliver at once (lower urgencies let idle phones defer it), and keep it four weeks for a device that is off. */
const TTL_SECONDS = 2_419_200;
const SEND_TIMEOUT_MS = 10_000;
const MAX_TITLE = 200;
const MAX_BODY = 1_000;

export class PushRefusal extends Error {}

export interface NotifierOptions {
  stateDir: string;
  subject: string;
  extraHosts: readonly string[];
  warn: (message: string) => void;
  /** Tests replace the network. */
  send?: PushSender;
  now?: () => number;
}

export class PushNotifier {
  private readonly store: PushStore;
  private readonly options: NotifierOptions;
  private readonly send: PushSender;

  constructor(options: NotifierOptions) {
    this.options = options;
    this.store = new PushStore(options.stateDir, options.warn);
    this.send = options.send ?? fetchSender;
  }

  /** The browser's `applicationServerKey`; the private key stays here. */
  async publicKey(): Promise<string> {
    return (await this.store.read()).vapidKeys.publicKey;
  }

  /** Adds or renews a browser's subscription (by endpoint); refused for an endpoint outside S12's limits or keys that are not a key. */
  async subscribe(subscription: { endpoint: string; keys: SubscriptionKeys; locale?: string | undefined }): Promise<void> {
    const verdict = checkEndpoint(subscription.endpoint, this.options.extraHosts);
    if (!verdict.ok) throw new PushRefusal("This push service is not allowed.");
    if (!isSubscriptionKeys(subscription.keys)) throw new PushRefusal("Invalid push subscription.");
    const entry: StoredSubscription = {
      endpoint: verdict.url.href,
      keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
      locale: pushLocale(subscription.locale),
      createdAt: this.now(),
    };
    await this.store.update((state) => {
      const others = state.subscriptions.filter((s) => s.endpoint !== entry.endpoint);
      state.subscriptions = [...others, entry].slice(-MAX_SUBSCRIPTIONS);
      return true;
    });
  }

  async count(): Promise<number> {
    return (await this.store.read()).subscriptions.length;
  }

  /** The same message to every device (workflows); resolves how many took it. */
  notify(payload: PushPayload): Promise<number> {
    return this.deliver(() => payload);
  }

  /** A session's run ended: its name (or "Session complete") and "Task finished.", in each device's language. */
  sessionComplete(sessionId: string, sessionName: string | undefined): Promise<number> {
    const name = sessionName?.trim();
    return this.deliver((locale) => ({
      title: name || PUSH_TEXTS[locale].sessionComplete,
      body: PUSH_TEXTS[locale].taskFinished,
      url: `/?session=${encodeURIComponent(sessionId)}`,
      tag: `pi-session-complete:${sessionId}`,
    }));
  }

  private async deliver(payloadFor: (locale: PushLocale) => PushPayload): Promise<number> {
    const state = await this.store.read();
    const subscriptions = [...state.subscriptions];
    if (subscriptions.length === 0) return 0;
    const results = await Promise.all(
      subscriptions.map((subscription) => this.deliverOne(subscription, state.vapidKeys, payloadFor(pushLocale(subscription.locale)))),
    );
    const gone = new Set(subscriptions.filter((_, index) => results[index] === "gone").map((s) => s.endpoint));
    if (gone.size > 0) {
      await this.store.update((current) => {
        const before = current.subscriptions.length;
        current.subscriptions = current.subscriptions.filter((s) => !gone.has(s.endpoint));
        return current.subscriptions.length !== before;
      });
    }
    return results.filter((result) => result === "delivered").length;
  }

  private async deliverOne(subscription: StoredSubscription, vapidKeys: VapidKeys, payload: PushPayload): Promise<"delivered" | "gone" | "failed"> {
    // Checked again: the file or P2W_PUSH_HOSTS may have changed since it was stored.
    if (!checkEndpoint(subscription.endpoint, this.options.extraHosts).ok) return "gone";
    try {
      const body = encryptPayload(fitPayload(payload), subscription.keys);
      const status = await this.send({
        endpoint: subscription.endpoint,
        body,
        headers: {
          Authorization: vapidAuthorization(subscription.endpoint, vapidKeys, this.options.subject, this.now()),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: String(TTL_SECONDS),
          Urgency: "high",
        },
      });
      if (status === 404 || status === 410) return "gone";
      return status >= 200 && status < 300 ? "delivered" : "failed";
    } catch {
      return "failed";
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}

/** The payload as JSON that fits one record: title and body shortened first, then the body further. */
export function fitPayload(payload: PushPayload): Buffer {
  // Never between the two halves of a surrogate pair.
  const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : text);
  let body = cut(payload.body, MAX_BODY);
  const title = cut(payload.title, MAX_TITLE);
  for (;;) {
    const bytes = Buffer.from(JSON.stringify({ ...payload, title, body }));
    if (bytes.length <= MAX_PLAINTEXT_BYTES || body.length === 0) return bytes;
    body = body.length > 2 ? cut(body, Math.floor(body.length / 2)) : "";
  }
}

const fetchSender: PushSender = async ({ endpoint, headers, body }) => {
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  await response.body?.cancel().catch(() => undefined);
  return response.status;
};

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
