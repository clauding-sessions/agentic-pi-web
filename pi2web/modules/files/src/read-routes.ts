// GET /api/files/<path>?type=list|read|download|meta|preview|watch
// list: a folder's entries. read: text in chunks as JSON, media and documents
// as bytes (ranges for seeking). download: any file as an attachment. meta:
// size, time, kind. preview: a DOCX as a page. watch: live sync (SSE).
import type { Stats } from "node:fs";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import {
  FileAccessError,
  accessDenied,
  fileResponse,
  listDirectory,
  nameListHiddenReasons,
  readTextPreviewChunk,
  sessionFileRoots,
  watchFile,
  type HiddenReasons,
} from "@pi2web/file-access";
import { contentDisposition, readQuery, sse, type App, type ServerContext } from "@pi2web/server";
import { findSessionFile, readSessionCached, sessionsDir } from "@pi2web/session-files";
import { languageOf } from "@pi2web/shared/file-language";
import { FILE_WATCH_HEARTBEAT_MS } from "@pi2web/shared/file-version";
import {
  DOCX_PREVIEW_MAX_BYTES,
  IMAGE_PREVIEW_MAX_BYTES,
  documentPreviewKind,
  getAudioMime,
  getDocumentMime,
  getImageMime,
  getVideoMime,
} from "@pi2web/shared/file-types";
import type { Context } from "hono";
import { docxPreviewHtml } from "./docx.ts";
import { answer, filePathOf } from "./paths.ts";
import { ReadQuery } from "./schemas.ts";
import { isPathReferencedByEntries } from "./session-references.ts";

const mediaMime = (path: string) => getImageMime(path) ?? getAudioMime(path) ?? getVideoMime(path) ?? getDocumentMime(path);

/** Whether the session's own transcript names exactly this path. */
async function referencedBySession(ctx: ServerContext, path: string, sessionId: string): Promise<boolean> {
  try {
    const file = await findSessionFile(await sessionsDir(ctx.config), sessionId);
    return file ? isPathReferencedByEntries(path, (await readSessionCached(file.path)).entries) : false;
  } catch {
    return false;
  }
}

export interface ReadOptions {
  /** What the listing leaves out (T5.2 asks Git; without it, the name list). */
  hiddenReasons?: HiddenReasons;
}

export function readRoutes(app: App, ctx: ServerContext, options: ReadOptions = {}): void {
  const roots = sessionFileRoots(ctx);
  const frameAncestors = ["frame-ancestors 'self'", ...ctx.config.frameAncestors].join(" ");
  // Documents the viewer frames: nothing runs or loads, and only our page may frame them.
  const documentCsp = `default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; sandbox; ${frameAncestors}`;

  const serve = (c: Context, path: string, s: Stats, mime: string, attachment: boolean) => {
    const headers: Record<string, string> = {
      "Content-Type": mime,
      "Content-Disposition": contentDisposition(attachment ? "attachment" : "inline", basename(path), "download"),
    };
    // An SVG opened as a document must not run script in our origin.
    if (mime === "image/svg+xml") headers["Content-Security-Policy"] = documentCsp;
    // The PDF viewer runs in our frame; a sandbox would block it, and it runs no script in our origin.
    if (mime === "application/pdf") headers["Content-Security-Policy"] = frameAncestors;
    return fileResponse(path, s.size, c.req.header("range"), headers);
  };

  app.get("/api/files/*", (c) =>
    answer(c, async () => {
      const path = filePathOf(c);
      const query = readQuery(c, ReadQuery);
      const all = await roots.list();
      let target = await roots.locate(path, all);
      // A chat link outside the folders: read (never list) a path the session names.
      if (target === undefined && query.type !== "list" && query.sessionId && (await referencedBySession(ctx, path, query.sessionId))) target = path;
      if (target === undefined) throw accessDenied();
      const s = await stat(target).catch(() => undefined);
      if (!s && query.type !== "watch") throw new FileAccessError(404, "Not found");

      if (query.type === "list") {
        if (!s?.isDirectory()) throw new FileAccessError(400, "Not a directory");
        const entries = await listDirectory(target, {
          showHidden: query.hidden === "1",
          hiddenReasons: options.hiddenReasons ?? nameListHiddenReasons,
          realRoots: await roots.realRoots(all),
          home: ctx.config.home,
        });
        // The path as asked: the tree matches its own nodes by it.
        return c.json({ entries, path });
      }
      if (query.type === "watch") {
        if (s && !s.isFile()) throw new FileAccessError(400, "Not a file");
        return sse(c, (sink) => {
          const stop = watchFile(target, s, (change) => sink.send(change, "change"), () => sink.close());
          // An event, not a comment: the viewer sees it and replaces a silent watch.
          const ping = setInterval(() => sink.send({}, "ping"), FILE_WATCH_HEARTBEAT_MS);
          sink.send({ filePath: path }, "connected");
          return () => {
            clearInterval(ping);
            stop();
          };
        });
      }
      if (!s?.isFile()) throw new FileAccessError(400, "Not a file");

      if (query.type === "download") return serve(c, target, s, mediaMime(target) ?? "application/octet-stream", true);
      if (query.type === "meta") {
        return c.json({
          size: s.size,
          // The watch's `change` events carry the same pair (file-version).
          mtime: s.mtime.toISOString(),
          language: languageOf(target),
          mime: mediaMime(target) ?? "text/plain",
          previewKind: documentPreviewKind(target),
        });
      }
      if (query.type === "preview") {
        if (documentPreviewKind(target) !== "docx") throw new FileAccessError(400, "Preview not available for this file type");
        if (s.size > DOCX_PREVIEW_MAX_BYTES) throw new FileAccessError(413, "DOCX too large for preview (>10MB)");
        const html = await docxPreviewHtml(target).catch(() => {
          throw new FileAccessError(400, "Could not read the document");
        });
        c.header("Content-Security-Policy", documentCsp);
        c.header("Cache-Control", "no-cache");
        return c.html(html);
      }
      // read
      const mime = mediaMime(target);
      if (mime) {
        if (getImageMime(target) && s.size > IMAGE_PREVIEW_MAX_BYTES) throw new FileAccessError(413, "Image too large (>10MB)");
        return serve(c, target, s, mime, false);
      }
      const offset = Number(query.offset ?? 0);
      if (offset > s.size) throw new FileAccessError(400, "Invalid text preview offset");
      const chunk = await readTextPreviewChunk(target, s.size, offset);
      return c.json({ ...chunk, language: languageOf(target), size: s.size, mtime: s.mtime.toISOString() });
    }),
  );
}
