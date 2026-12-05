//   GET  /api/push/config     { publicKey }  the VAPID key for PushManager.subscribe
//   POST /api/push/subscribe  { subscription: { endpoint, keys }, locale? }  add or renew (S12: push services only)
import { fail, readJson, type App } from "@pi2web/server";
import { SubscribeBody } from "../models/schemas.ts";
import { PushRefusal, type PushNotifier } from "../services/push-notifier.ts";

export function pushRoutes(app: App, notifier: PushNotifier): void {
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
}
