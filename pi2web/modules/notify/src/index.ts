// Web push (T10.1, PLAN §8 E44): the browser subscribes once notifications
// are allowed, and the server pushes when a session's run ends and for
// workflows (Pi Notify, error workflows, approvals; handed over in
// src/modules.ts).
import type { P2wModule } from "@pi2web/server";
import { pushRoutes } from "./controllers/push-routes.ts";
import { pushOnCompletion } from "./services/completion-push.ts";
import { pushNotifier, type PushSender } from "./services/push-notifier.ts";

export { announcesCompletion } from "./services/completion-push.ts";
export { checkEndpoint } from "./services/push-endpoints.ts";
export { PushNotifier, PushRefusal, fitPayload, pushNotifier, type PushPayload, type PushSender } from "./services/push-notifier.ts";

export function createNotifyModule(options: { send?: PushSender } = {}): P2wModule {
  return {
    name: "notify",
    routes(app, ctx) {
      const notifier = pushNotifier(ctx, options.send);
      pushOnCompletion(ctx, notifier);
      pushRoutes(app, notifier);
    },
  };
}

export const notifyModule: P2wModule = createNotifyModule();
