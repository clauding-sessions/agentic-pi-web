// A session's HTML export (GET /api/sessions/:id/export, `?inline=1` to view
// it): pi writes it (`pi --export <file> <output>`, the exporter of its own
// /export) into a private temporary folder; Pi2Web only hands it on. The page
// is pi's, with pi's scripts and the transcript's text, so it is served as a
// sandboxed document (S3, PLAN §8 E17): its scripts run, but in an opaque
// origin with no cookies, storage or same-origin requests, and nothing may
// frame it. Beyond the task's header, it may load nothing from the network.
import { mkdtemp, open, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { findSessionFile, sessionsDir } from "@pi2web/session-files";
import { contentDisposition, fail, readQuery, type App, type ServerContext } from "@pi2web/server";
import { ExportQuery, SessionIdSchema } from "./schemas.ts";

/**
 * The export's own policy. `sandbox allow-scripts allow-popups` and
 * `frame-ancestors 'none'` are S3; the rest keeps a script in it (pi's, or one
 * a transcript smuggled past pi's renderer) from sending the transcript
 * anywhere: everything it shows is inline or a `data:` URL.
 */
export const EXPORT_CSP = [
  "sandbox allow-scripts allow-popups",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const EXPORT_TIMEOUT_MS = 120_000;
/** Exports at once: each is a pi process reading a whole session file. */
const MAX_CONCURRENT = 4;
/** pi's export of a session pi2web can list stays far below this; a larger file is not sent. */
const MAX_EXPORT_BYTES = 1024 * 1024 * 1024;

export function exportRoutes(app: App, ctx: ServerContext): void {
  let active = 0;

  app.get("/api/sessions/:id/export", async (c) => {
    const parsedId = SessionIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) fail(400, "Invalid session id");
    const id = parsedId.data;
    const { inline } = readQuery(c, ExportQuery);
    // The path comes from pi's session directory by the checked header, never from the client.
    const file = await findSessionFile(await sessionsDir(ctx.config), id);
    if (!file) {
      // pi writes a session with its first reply.
      if (ctx.processes.get(id)) fail(409, "Nothing to export yet: the session has not been saved");
      fail(404, "Session not found");
    }
    if (active >= MAX_CONCURRENT) {
      c.header("Retry-After", "5");
      fail(503, "Too many exports at once. Try again in a moment.");
    }

    active++;
    // Per request and private (0700): no other local user can read or swap the output.
    const dir = await mkdtemp(join(tmpdir(), "pi2web-export-"));
    let handle;
    try {
      const output = join(dir, "session.html");
      try {
        // The temporary folder is pi's working directory: no project's settings come into play.
        await ctx.processes.exportHtml(file.path, output, { cwd: dir, timeoutMs: EXPORT_TIMEOUT_MS });
      } catch (error) {
        ctx.log.warn(`Export of session ${id} failed: ${error instanceof Error ? error.message : "unknown error"}.`);
        fail(500, "pi could not export the session");
      }
      handle = await open(output, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => fail(500, "pi could not export the session"));
      const info = await handle.stat();
      if (!info.isFile()) fail(500, "pi could not export the session");
      if (info.size > MAX_EXPORT_BYTES) fail(413, "The export is too large to send");
      // The open handle keeps the file readable after its folder is gone.
      await rm(dir, { recursive: true, force: true });
      const name = `pi-session-${basename(file.path, ".jsonl")}.html`;
      const stream = Readable.toWeb(handle.createReadStream()) as ReadableStream<Uint8Array>;
      handle = undefined;
      return c.body(stream, 200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": String(info.size),
        "Content-Disposition": contentDisposition(inline === "1" ? "inline" : "attachment", name, "session.html"),
        "Content-Security-Policy": EXPORT_CSP,
        "X-Frame-Options": "DENY",
        "Cache-Control": "no-store",
      });
    } finally {
      active--;
      await handle?.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}
