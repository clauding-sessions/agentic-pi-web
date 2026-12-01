// GET /api/files/<path>?type=watch: server-sent events for the viewer's live
// refresh. `connected` once the watcher exists (the viewer reads its snapshot
// only then, so no change falls between), `change` with the new size and
// time, `ping` every 30 s: a watch silent for a few pings is a half-open
// connection, and the viewer opens a new one.
import type { Context } from "hono";
import { watchFile, type AuthorizedPath, type FileWatch } from "@pi2web/files";
import { fail, sse } from "@pi2web/server";

export const FILE_WATCH_PING_MS = 30_000;

let openWatches = 0;

/** Open watch streams, for the Debug panel (T10.1). */
export function countFileWatches(): number {
  return openWatches;
}

export function watchRoute(c: Context, allowed: AuthorizedPath, watchFn?: Parameters<typeof watchFile>[3]): Response {
  if (allowed.stat && !allowed.stat.isFile()) fail(400, "Not a file");
  return sse(c, (sink) => {
    let watch: FileWatch;
    try {
      watch = watchFile(
        allowed.path,
        (change) => sink.send(change, "change"),
        () => sink.close(),
        watchFn,
      );
    } catch {
      sink.send({ message: "Failed to watch file" }, "error");
      sink.close();
      return undefined;
    }
    openWatches++;
    sink.send({ filePath: allowed.path }, "connected");
    const ping = setInterval(() => sink.send({}, "ping"), FILE_WATCH_PING_MS);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      clearInterval(ping);
      watch.close();
      openWatches--;
    };
  });
}
