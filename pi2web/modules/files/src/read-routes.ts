// GET /api/files/<path>: list a folder, read or download a file, its meta
// data, the DOCX preview, and a watch for the open viewer. Every path is
// checked against the allow-list (packages/files, access.ts) after resolving
// links, then the real path is opened, so what was checked is what is read.
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Context } from "hono";
import {
  docxPreviewHtml,
  fileBodyStream,
  hasParentDirectorySegment,
  languageOf,
  openRegularFile,
  parseByteRange,
  readTextPreviewChunk,
  watchFile,
  withOutsideLinkTargets,
  type FileAccess,
  type OpenedFile,
} from "@pi2web/files";
import { fileTreeHiddenReasons } from "@pi2web/git";
import { findSessionFile, isFilePathReferencedByEntries, readSessionFile, sessionsDir } from "@pi2web/session-files";
import { contentDisposition, fail, readQuery, sse, type App, type ServerContext } from "@pi2web/server";
import {
  DOCX_PREVIEW_MAX_BYTES,
  IMAGE_PREVIEW_MAX_BYTES,
  documentPreviewKind,
  getAudioMime,
  getDocumentMime,
  getFileExt,
  getImageMime,
  getVideoMime,
} from "@pi2web/shared/file-types";
import { FileGetQuery } from "./schemas.ts";
import { requestedFilePath } from "./request-path.ts";

/** The viewer's heartbeat (`FILE_WATCH_HEARTBEAT_MS` in the web app): an event, since browsers hide comments. */
const WATCH_HEARTBEAT_MS = 30_000;

const mediaMime = (path: string) => getImageMime(path) ?? getAudioMime(path) ?? getVideoMime(path) ?? getDocumentMime(path);

/** Documents the viewer frames: nothing runs or loads in them, only our page may frame them. */
function documentCsp(ctx: ServerContext, sandbox: boolean): string {
  return [
    "default-src 'none'",
    "img-src data:",
    "style-src 'unsafe-inline'",
    "base-uri 'none'",
    "form-action 'none'",
    ["frame-ancestors 'self'", ...ctx.config.frameAncestors].join(" "),
    ...(sandbox ? ["sandbox"] : []),
  ].join("; ");
}

/** True when the session's own transcript names exactly this path (read only, never list). */
async function referencedBySession(ctx: ServerContext, sessionId: string | undefined, filePath: string): Promise<boolean> {
  if (!sessionId) return false;
  try {
    const file = await findSessionFile(await sessionsDir(ctx.config), sessionId);
    return file ? isFilePathReferencedByEntries(filePath, (await readSessionFile(file.path)).entries) : false;
  } catch {
    return false;
  }
}

function serveFile(c: Context, ctx: ServerContext, file: OpenedFile, path: string, contentType: string, download: boolean): Response {
  const { size } = file.stat;
  c.header("Content-Type", contentType);
  // no-transform: a byte range must stay a range of the bytes as stored.
  c.header("Cache-Control", "no-cache, no-transform");
  c.header("Accept-Ranges", "bytes");
  c.header("Content-Disposition", contentDisposition(download ? "attachment" : "inline", basename(path), "download"));
  // SVG is the one preview type a browser runs as a document; PDF is framed by the viewer.
  if (contentType === "image/svg+xml") c.header("Content-Security-Policy", documentCsp(ctx, true));
  if (contentType === "application/pdf") c.header("Content-Security-Policy", ["frame-ancestors 'self'", ...ctx.config.frameAncestors].join(" "));
  const range = parseByteRange(c.req.header("range"), size);
  if (range === "invalid") {
    void file.handle.close();
    c.header("Content-Range", `bytes */${size}`);
    return c.body(null, 416);
  }
  if (!range) {
    c.header("Content-Length", String(size));
    return c.body(fileBodyStream(file));
  }
  c.header("Content-Length", String(range.end - range.start + 1));
  c.header("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  return c.body(fileBodyStream(file, range), 206);
}

async function listFolder(c: Context, access: FileAccess, directory: string, showHidden: boolean): Promise<Response> {
  const dirents = await readdir(directory, { withFileTypes: true });
  const hiddenReason = await fileTreeHiddenReasons(directory, dirents.map((d) => d.name));
  const entries: { name: string; isDir: boolean; size: number; modified: string; hidden?: "ignored" | "excluded" }[] = [];
  for (const d of dirents) {
    const hidden = hiddenReason(d.name);
    if (hidden === "always" || (hidden && !showHidden)) continue;
    // Without type information (a link, some filesystems) stat says what it is.
    let isDir: boolean | null = d.isDirectory() ? true : d.isFile() ? false : null;
    if (isDir === null) {
      try {
        isDir = (await stat(join(directory, d.name))).isDirectory();
      } catch {
        continue;
      }
    }
    const entry = { name: d.name, isDir, size: 0, modified: "" };
    entries.push(hidden ? { ...entry, hidden } : entry);
  }
  entries.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
  return c.json({ entries: await withOutsideLinkTargets(directory, entries, dirents, await access.roots()), path: directory });
}

function watch(c: Context, filePath: string): Response {
  return sse(c, (sink) => {
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let stop: () => void = () => {};
    try {
      stop = watchFile(
        filePath,
        (change) => sink.send(change, "change"),
        () => sink.close(),
      );
    } catch {
      sink.send({ message: "Failed to watch file" }, "error");
      sink.close();
      return undefined;
    }
    // After the watcher exists: the client takes its snapshot on this event.
    sink.send({ filePath }, "connected");
    heartbeat = setInterval(() => sink.send({}, "ping"), WATCH_HEARTBEAT_MS);
    return () => {
      clearInterval(heartbeat);
      heartbeat = undefined;
      stop();
    };
  });
}

export function readRoutes(app: App, ctx: ServerContext, access: FileAccess): void {
  app.get("/api/files/*", async (c) => {
    const filePath = requestedFilePath(c);
    if (hasParentDirectorySegment(filePath)) fail(403, "Access denied");
    const query = readQuery(c, FileGetQuery);
    const { type } = query;

    // A folder is listed only inside the roots; a file the session's transcript names may be read.
    const byRoot = await access.allows(filePath);
    const byReference = !byRoot && type !== "list" && (await referencedBySession(ctx, query.sessionId, filePath));
    if (!byRoot && !byReference) fail(403, "Access denied");

    // A watch may wait for a file that does not exist yet: its folder is checked instead.
    let real: string;
    try {
      real = await realpath(filePath);
    } catch {
      if (type !== "watch") fail(404, "Not found");
      if (!byReference && !(await access.allowsExisting(dirname(filePath)))) fail(403, "Access denied");
      return watch(c, filePath);
    }
    if (!byReference && !(await access.allowsExisting(filePath))) fail(403, "Access denied");

    if (type === "list") {
      if (!(await stat(real)).isDirectory()) fail(400, "Not a directory");
      return listFolder(c, access, real, query.hidden === "1");
    }
    if (type === "watch") return watch(c, real);

    const file = await openRegularFile(real);
    if (!file) fail(400, "Not a file");
    let handedOff = false;
    try {
      const size = file.stat.size;
      if (type === "download") {
        handedOff = true;
        return serveFile(c, ctx, file, filePath, mediaMime(filePath) ?? "application/octet-stream", true);
      }
      if (type === "meta") {
        return c.json({
          size,
          mtime: file.stat.mtime.toISOString(),
          language: languageOf(filePath),
          mime: mediaMime(filePath) ?? "text/plain",
          previewKind: documentPreviewKind(filePath),
        });
      }
      if (type === "preview") {
        if (getFileExt(filePath) !== "docx") fail(400, "Preview not available for this file type");
        if (size > DOCX_PREVIEW_MAX_BYTES) fail(413, "DOCX too large for preview (>10MB)");
        const html = await docxPreviewHtml(await file.handle.readFile(), filePath).catch(() => fail(422, "Could not read the document"));
        c.header("Content-Security-Policy", documentCsp(ctx, true));
        c.header("Cache-Control", "no-cache");
        return c.html(html);
      }
      // type === "read"
      const mime = mediaMime(filePath);
      if (mime) {
        if (getImageMime(filePath) && size > IMAGE_PREVIEW_MAX_BYTES) fail(413, "Image too large (>10MB)");
        handedOff = true;
        return serveFile(c, ctx, file, filePath, mime, false);
      }
      const offset = Number(query.offset ?? 0);
      if (!Number.isSafeInteger(offset) || offset > size) fail(400, "Invalid text preview offset");
      const chunk = await readTextPreviewChunk(file.handle, size, offset);
      return c.json({ ...chunk, language: languageOf(filePath), size, mtime: file.stat.mtime.toISOString() });
    } finally {
      if (!handedOff) await file.handle.close();
    }
  });
}
