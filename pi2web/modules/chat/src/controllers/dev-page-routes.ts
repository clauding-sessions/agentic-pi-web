// A bare chat page for trying the server without the real UI (P2W_DEV=1).
import type { App } from "@pi2web/server";
import { DEV_PAGE_HTML, DEV_PAGE_SCRIPT } from "../views/dev-page.ts";

export function devRoutes(app: App): void {
  app.get("/dev/chat", (c) => c.html(DEV_PAGE_HTML));
  app.get("/dev/chat.js", (c) => c.body(DEV_PAGE_SCRIPT, 200, { "Content-Type": "text/javascript; charset=utf-8" }));
}
