// GET /api/files/<path>?type=list|read|download|meta|preview|watch.
// The path is the URL's own segments after /api/files/, each decoded alone.
import type { Context } from "hono";
import {
  IMAGE_PREVIEW_MAX_BYTES,
  documentPreviewKind,
  fileBodyStream,
  getFileExt,
  getImageMime,
  languageOf,
  mediaMime,
  parseRange,
  pathFromSegments,
  readTextPreviewChunk,
} from "@pi2web/files";
import { contentDisposition, fail, readQuery, sse, type App } from "@pi2web/server";
import { basename } from "node:path";
import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { ReadQuery } from "../models/schemas.ts";
import { docxToHtml } from "../services/docx-preview.ts";
import type { FileReadService } from "../services/file-read-service.ts";
import { docxPreviewPage } from "../views/docx-preview-page.ts";
import { fileErrors } from "./file-errors.ts";

/** The viewer's watch heartbeat (packages/web/lib/files/file-version.ts: FILE_WATCH_HEARTBEAT_MS). */
export const FILE_WATCH_HEARTBEAT_MS = 30_000;

// Every API answer gets `frame-ancestors 'none'; sandbox` unless it sets its
// own policy (packages/server/src/headers.ts). The viewer frames PDFs and the
// DOCX preview, so file bodies say who may frame them: the app, and the
// launchers P2W_FRAME_ANCESTORS names (frame-ancestors checks every ancestor).
// A PDF gets nothing more, or Chrome's viewer may refuse it.
export const frameAncestors = (extra: readonly string[]) => ["frame-ancestors 'self'", ...extra].join(" ");

// SVG is the one preview type a browser runs as a document: opened directly
// (a link in a transcript), a repository's SVG would run script in our origin.
// The policy only affects documents; the viewer's <img> ignores it.
export const documentCsp = (extra: readonly string[]) =>
  `default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; ${frameAncestors(extra)}`;

const streamed = new WeakSet<Response>();

export function filePathOf(c: Context): string {
  const pathname = new URL(c.req.url).pathname;
  return pathFromSegments(pathname.slice("/api/files/".length).split("/"));
}

export function readRoutes(app: App, files: FileReadService, ancestors: readonly string[]): void {
  app.get("/api/files/*", async (c) => {
    const query = readQuery(c, ReadQuery);
    return fileErrors(async () => {
      const filePath = filePathOf(c);
      if (query.type === "list") {
        c.header("Cache-Control", "no-store");
        return c.json(await files.list(filePath, query.hidden === "1"));
      }
      if (query.type === "watch") return watch(c, files, filePath, query.holder);
      const { handle, info } = await files.open(filePath);
      let handed = false;
      try {
        const response = await answer(c, query, filePath, handle, info, ancestors);
        handed = streamed.has(response);
        return response;
      } finally {
        // A streamed body closes its handle itself when it ends.
        if (!handed) await handle.close();
      }
    });
  });
}

async function answer(c: Context, query: { type: string; offset?: string | undefined }, filePath: string, handle: FileHandle, info: Stats, ancestors: readonly string[]): Promise<Response> {
  if (query.type === "meta") {
    return c.json({
      size: info.size,
      // The watch's `change` events carry the same pair (lib/files/file-version.ts).
      mtime: info.mtime.toISOString(),
      language: languageOf(filePath),
      mime: mediaMime(filePath) ?? "text/plain",
      previewKind: documentPreviewKind(filePath),
    });
  }
  if (query.type === "download") return stream(c, handle, info, filePath, mediaMime(filePath) ?? "application/octet-stream", true, ancestors);
  if (query.type === "preview") {
    if (getFileExt(filePath) !== "docx") fail(400, "No preview for this file type");
    const page = docxPreviewPage(await docxToHtml(handle, info), basename(filePath));
    return new Response(page, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
        "Content-Security-Policy": documentCsp(ancestors),
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  const mime = mediaMime(filePath);
  if (mime) {
    if (getImageMime(filePath) && info.size > IMAGE_PREVIEW_MAX_BYTES) fail(413, "Image too large (>10MB)");
    return stream(c, handle, info, filePath, mime, false, ancestors);
  }
  const offset = Number(query.offset ?? 0);
  if (offset > info.size) fail(400, "Invalid offset");
  const chunk = await readTextPreviewChunk(handle, info.size, offset);
  return c.json({ ...chunk, language: languageOf(filePath), size: info.size, mtime: info.mtime.toISOString() });
}

function stream(c: Context, handle: FileHandle, info: Stats, filePath: string, contentType: string, asDownload: boolean, ancestors: readonly string[]): Response {
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Cache-Control": "no-cache, no-transform",
    "Accept-Ranges": "bytes",
    "Content-Disposition": contentDisposition(asDownload ? "attachment" : "inline", basename(filePath), "download"),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": contentType === "image/svg+xml" ? documentCsp(ancestors) : frameAncestors(ancestors),
  };
  const range = parseRange(c.req.header("range"), info.size);
  if (range === "invalid") {
    // No body: the route closes the handle.
    return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${info.size}` } });
  }
  const response = range
    ? new Response(fileBodyStream(handle, range), {
        status: 206,
        headers: { ...headers, "Content-Length": String(range.end - range.start + 1), "Content-Range": `bytes ${range.start}-${range.end}/${info.size}` },
      })
    : new Response(fileBodyStream(handle), { headers: { ...headers, "Content-Length": String(info.size) } });
  streamed.add(response);
  return response;
}

async function watch(c: Context, files: FileReadService, filePath: string, holder: string | undefined): Promise<Response> {
  await files.checkWatchable(filePath);
  return sse(c, (sink) => {
    let stop: (() => void) | undefined;
    try {
      stop = files.watch(
        filePath,
        (change) => sink.send(change, "change"),
        () => sink.close(),
      );
    } catch {
      sink.send({ message: "Failed to watch file" }, "error");
      sink.close();
      return undefined;
    }
    // The client snapshots only after this, so it comes once the watcher exists.
    sink.send({ filePath }, "connected");
    const heartbeat = setInterval(() => sink.send({}, "ping"), FILE_WATCH_HEARTBEAT_MS);
    return () => {
      clearInterval(heartbeat);
      stop?.();
    };
  }, { debug: { kind: "file-watch", holder } });
}
