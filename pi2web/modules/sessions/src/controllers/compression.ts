import { compress } from "hono/compress";
import type { App } from "@pi2web/server";

/**
 * A long list or history is megabytes of JSON; Pi Web had Next compress it.
 * JSON only: images are compressed already, and the SSE stream is not here.
 */
export function compressSessionJson(app: App): void {
  const json = compress({ contentTypeFilter: /^application\/json/ });
  app.use("/api/sessions", json);
  app.use("/api/sessions/*", json);
}
