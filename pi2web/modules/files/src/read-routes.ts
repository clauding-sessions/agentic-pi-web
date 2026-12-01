// GET /api/files/<path>?type=list|read|download|meta|preview|watch. Paths and
// JSON shapes as in Pi Web, so the explorer and viewer read them unchanged.
import { basename } from "node:path";
import { Readable } from "node:stream";
import type { Context } from "hono";
import {
  authorizePath,
  convertDocx,
  docxPreviewPage,
  languageOf,
  listDirectory,
  openRegularFile,
  parseRange,
  readTextPreview,
  type AuthorizedPath,
  type ByteRange,
  type FileRoots,
  type OpenFile,
} from "@pi2web/files";
import { contentDisposition, fail, readQuery, type App, type ServerContext } from "@pi2web/server";
import { IMAGE_PREVIEW_MAX_BYTES, documentPreviewKind, getAudioMime, getDocumentMime, getFileExt, getImageMime, getVideoMime } from "@pi2web/shared/file-types";
import { answerFileErrors, requestFilePath, sessionReferenceCheck } from "./context.ts";
import { ReadQuery } from "./schemas.ts";
import { watchRoute } from "./watch.ts";

/** The policy of a document Pi2Web renders from a file (SVG, DOCX preview): no script, nothing from the network. */
export function fileDocumentCsp(frameAncestors: readonly string[]): string {
  return ["default-src 'none'", "img-src data:", "style-src 'unsafe-inline'", "base-uri 'none'", "form-action 'none'", ["frame-ancestors 'self'", ...frameAncestors].join(" ")].join("; ");
}

const mimeOf = (path: string) => getImageMime(path) ?? getAudioMime(path) ?? getVideoMime(path) ?? getDocumentMime(path);

export function readRoutes(app: App, ctx: ServerContext, roots: FileRoots): void {
  app.get("/api/files/*", (c) =>
    answerFileErrors(c, async () => {
      const filePath = requestFilePath(c.req.url);
      const query = readQuery(c, ReadQuery);
      const allowed = await authorizePath(filePath, await roots.get(), {
        // A listing never opens by mention: it would reveal a whole folder.
        isReferenced: query.type === "list" ? undefined : sessionReferenceCheck(ctx, query.sessionId),
        allowMissing: query.type === "watch",
      });
      switch (query.type) {
        case "list":
          return list(c, ctx, allowed, await roots.get(), query.hidden === "1");
        case "watch":
          return watchRoute(c, allowed);
        case "meta":
          return meta(c, allowed);
        case "preview":
          return withFile(allowed, (file) => preview(c, ctx, allowed, file));
        case "download":
          return withFile(allowed, (file) => streamFile(c, ctx, allowed.path, file, mimeOf(allowed.path) ?? "application/octet-stream", "attachment"));
        case "read":
          return withFile(allowed, (file) => read(c, ctx, allowed.path, file, query.offset));
      }
    }),
  );
}

/** Files whose handle a streamed response closes when it ends. */
const streamed = new WeakSet<OpenFile>();

/** Opens the real path; the handle is closed here unless a response streams it. */
async function withFile(allowed: AuthorizedPath, run: (file: OpenFile) => Promise<Response> | Response): Promise<Response> {
  if (!allowed.stat?.isFile() || !allowed.real) fail(400, "Not a file");
  const file = await openRegularFile(allowed.real);
  try {
    return await run(file);
  } finally {
    if (!streamed.has(file)) await file.handle.close();
  }
}

async function list(c: Context, ctx: ServerContext, allowed: AuthorizedPath, rootSet: Set<string>, showHidden: boolean): Promise<Response> {
  if (!allowed.stat?.isDirectory() || !allowed.real) fail(400, "Not a directory");
  const { entries, truncated } = await listDirectory(allowed.real, { roots: rootSet, showHidden, env: ctx.processes.env });
  return c.json({ entries, path: allowed.path, ...(truncated ? { truncated } : {}) });
}

function meta(c: Context, allowed: AuthorizedPath): Response {
  if (!allowed.stat?.isFile()) fail(400, "Not a file");
  return c.json({
    size: allowed.stat.size,
    // A watch's `change` events carry the same pair.
    mtime: allowed.stat.mtime.toISOString(),
    language: languageOf(allowed.path),
    mime: mimeOf(allowed.path) ?? "text/plain",
    previewKind: documentPreviewKind(allowed.path),
  });
}

async function read(c: Context, ctx: ServerContext, path: string, file: OpenFile, rawOffset: string | undefined): Promise<Response> {
  const mime = mimeOf(path);
  if (mime) {
    if (getImageMime(path) && file.stat.size > IMAGE_PREVIEW_MAX_BYTES) fail(413, "Image too large (>10MB)");
    return streamFile(c, ctx, path, file, mime, "inline");
  }
  const chunk = await readTextPreview(file, Number(rawOffset ?? 0));
  return c.json({ ...chunk, language: languageOf(path), size: file.stat.size, mtime: file.stat.mtime.toISOString() });
}

async function preview(c: Context, ctx: ServerContext, allowed: AuthorizedPath, file: OpenFile): Promise<Response> {
  if (getFileExt(allowed.path) !== "docx") fail(400, "Preview not available for this file type");
  const html = docxPreviewPage(await convertDocx(file), basename(allowed.path));
  c.header("Content-Security-Policy", fileDocumentCsp(ctx.config.frameAncestors));
  c.header("Content-Type", "text/html; charset=utf-8");
  return c.body(html);
}

/**
 * The file's bytes as stored, or one range of them. Read from disk only as
 * fast as the client takes them. SVG is the one type a browser runs as a
 * document when opened directly, so it gets a policy without script; a PDF
 * may be framed by the viewer.
 */
function streamFile(c: Context, ctx: ServerContext, path: string, file: OpenFile, contentType: string, disposition: "inline" | "attachment"): Response {
  const { size } = file.stat;
  const range = parseRange(c.req.header("range"), size);
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Content-Disposition": contentDisposition(disposition, basename(path), "download"),
  };
  if (disposition === "inline" && contentType === "image/svg+xml") headers["Content-Security-Policy"] = `${fileDocumentCsp(ctx.config.frameAncestors)}; sandbox`;
  if (disposition === "inline" && contentType === "application/pdf") headers["Content-Security-Policy"] = ["frame-ancestors 'self'", ...ctx.config.frameAncestors].join(" ");
  if (range === "invalid") {
    return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  }
  const bounds: ByteRange | undefined = range;
  const stream = file.handle.createReadStream({ start: bounds?.start ?? 0, ...(bounds ? { end: bounds.end } : {}), autoClose: true });
  const body = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
  streamed.add(file);
  if (!bounds) return new Response(body, { headers: { ...headers, "Content-Length": String(size) } });
  return new Response(body, {
    status: 206,
    headers: { ...headers, "Content-Length": String(bounds.end - bounds.start + 1), "Content-Range": `bytes ${bounds.start}-${bounds.end}/${size}` },
  });
}
