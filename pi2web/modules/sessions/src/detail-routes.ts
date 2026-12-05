// One session: its first history page with its tree, info and totals
// (`GET /api/sessions/:id`), older pages (`/context`), and the bodies a page
// left out (a thinking block, a tool result's image). Read from pi's file,
// plus what pi holds and has not written while it runs the session (live.ts).
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { readNoticeSettings, TrustStore, type NoticeFlags } from "@pi2web/pi-config";
import {
  attachTranscriptNotices,
  buildSessionContext,
  buildTree,
  computeSessionStats,
  computeSessionTotalActiveMs,
  fingerprint,
  projectTree,
  readSessionEntry,
  sessionTranscriptNotices,
  sideOwnEntries,
  toSummaryTree,
  MAX_TOOL_RESULT_IMAGE_BYTES,
  TOOL_RESULT_IMAGE_MIMES,
  type SessionCatalog,
  type SessionEntry,
} from "@pi2web/session-files";
import { fail, readQuery, type App, type ServerContext } from "@pi2web/server";
import { latestToolSelection } from "@pi2web/bridge/tool-selection";
import { latestSandboxSetting } from "@pi2web/sandbox/setting";
import { readLiveSession, type LiveSession } from "./live.ts";
import { isRemotePath } from "@pi2web/shared/remote-ids";
import { BlockQuery, ContextQuery, DetailQuery, EntryIdSchema, SessionIdSchema } from "./schemas.ts";

const DEFAULT_TAIL = 50;
const MAX_TAIL = 1000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseId(id: string): string {
  const parsed = SessionIdSchema.safeParse(id);
  if (!parsed.success) fail(400, "Invalid session id");
  return parsed.data;
}

/**
 * A freshness token for the page's view cache: the file's fingerprint, the
 * read source and the snapshot's shape. Not a content hash, not a permission.
 */
async function revision(session: LiveSession, notices: NoticeFlags): Promise<string> {
  const fp = session.path ? await fingerprint(session.path) : undefined;
  const { entries, leafId } = session.contents;
  return createHash("sha256")
    .update(JSON.stringify({ fp: fp ? `${fp.size}:${fp.mtimeMs}` : "missing", source: session.live ? "runtime" : "disk", entries: entries.length, latest: entries.at(-1)?.id ?? null, leaf: leafId, notices }))
    .digest("base64url")
    .slice(0, 22);
}

/** pi's `notices.*` for the session's folder (a trusted project's over the global ones). */
async function noticeSettings(ctx: ServerContext, cwd: unknown): Promise<NoticeFlags> {
  // A remote PC's folder has no settings here.
  const folder = typeof cwd === "string" && cwd && !isRemotePath(cwd) ? cwd : undefined;
  const trusted = folder ? await new TrustStore(ctx.config.piAgentDir).status(folder, ctx.config.home).then((s) => s.trusted, () => false) : false;
  return readNoticeSettings(ctx.config.piAgentDir, folder, trusted);
}

export function detailRoutes(app: App, ctx: ServerContext, catalog: SessionCatalog): void {
  const load = async (id: string): Promise<LiveSession> => {
    const session = await readLiveSession(ctx, id);
    if (!session) fail(404, "Session not found");
    return session;
  };

  app.get("/api/sessions/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    const query = readQuery(c, DetailQuery);
    if (query.force === "1") catalog.invalidate();
    const session = await load(id);
    const { entries, leafId, header, name } = session.contents;
    const fullTree = projectTree(buildTree(entries));
    const tail = Math.min(query.tail ?? DEFAULT_TAIL, MAX_TAIL);
    const notices = await noticeSettings(ctx, header.cwd);
    const context = attachTranscriptNotices(buildSessionContext(entries, leafId, {
      deferThinking: query.deferThinking !== undefined,
      deferToolResultImages: query.deferMedia !== undefined,
      tail,
      sessionId: id,
    }), sessionTranscriptNotices(entries, notices, leafId));
    const own = sideOwnEntries(entries);
    const stats = computeSessionStats(own);
    const toolNames = latestToolSelection(entries);
    const sandbox = latestSandboxSetting(entries);
    const row = session.path ? await catalog.row(session.path) : null;
    // The header names its parent by path; only a session of the list answers for it,
    // never whatever file the path points to.
    const parentPath = typeof header.parentSession === "string" ? resolve(header.parentSession) : undefined;
    const parentSessionId = parentPath ? (await catalog.list({ allowStale: true })).find((s) => resolve(s.path) === parentPath)?.id : undefined;
    const info = row
      ? {
          ...row,
          ...(name ? { name } : {}),
          messageCount: stats.totalMessages,
          ...(parentSessionId ? { parentSessionId } : {}),
          ...(row.relation?.kind === "fork" && parentSessionId ? { relation: { kind: "fork" as const, originSessionId: parentSessionId } } : {}),
          transient: false,
        }
      : null;
    return c.json({
      sessionId: id,
      filePath: session.path,
      info,
      leafId,
      tree: query.tree === "summary" ? toSummaryTree(fullTree) : fullTree,
      ...(query.tree === "summary" ? { treeFormat: "summary" as const } : {}),
      snapshotRevision: await revision(session, notices),
      context,
      stats,
      totalActiveMs: computeSessionTotalActiveMs(own),
      // The composer's tool preset when the session pins one (T7.4).
      ...(toolNames ? { toolNames } : {}),
      // The session's sandbox choice when it is on (T8.1); whether it starts is the bridge's to say.
      // A remote PC's sandbox is the PC's to set (PLAN E48): on when it requires one, with the network.
      ...(remoteSandbox(ctx, id) ?? (sandbox.enabled ? { sandbox } : {})),
    });
  });

  app.get("/api/sessions/:id/context", async (c) => {
    const id = parseId(c.req.param("id"));
    const query = readQuery(c, ContextQuery);
    const { entries, leafId, header } = (await load(id)).contents;
    // Without a leaf, pi's own; the answer names it.
    const branchLeafId = query.leafId ?? leafId;
    const tail = Math.min(query.tail ?? DEFAULT_TAIL, MAX_TAIL);
    const notices = sessionTranscriptNotices(entries, await noticeSettings(ctx, header.cwd), branchLeafId);
    const context = attachTranscriptNotices(buildSessionContext(entries, query.before ?? branchLeafId, {
      deferThinking: query.deferThinking !== undefined,
      deferToolResultImages: query.deferMedia !== undefined,
      tail,
      // `before` is the oldest entry already shown: the page is its ancestors only.
      excludeLeaf: query.before !== undefined,
      sessionId: id,
    }), notices);
    return c.json({ context, tail, before: query.before ?? null, leafId: branchLeafId });
  });

  /** One entry, from the file without reading a large one whole, else from pi while it runs the session. */
  const entryOf = async (id: string, entryId: string): Promise<SessionEntry | undefined> => {
    const session = await readLiveSession(ctx, id);
    if (!session) fail(404, "Session not found");
    if (session.path) {
      const entry = await readSessionEntry(session.path, entryId);
      if (entry || !session.live) return entry;
    }
    return session.contents.entries.find((e) => e.id === entryId);
  };

  const params = (c: { req: { param(name: string): string } }) => {
    const entryId = EntryIdSchema.safeParse(c.req.param("entryId"));
    if (!entryId.success) fail(400, "Invalid entry id");
    return { id: parseId(c.req.param("id")), entryId: entryId.data };
  };

  app.get("/api/sessions/:id/entries/:entryId/thinking", async (c) => {
    const { id, entryId } = params(c);
    const { blockIndex } = readQuery(c, BlockQuery);
    const entry = await entryOf(id, entryId);
    if (!entry || entry.type !== "message" || entry.message?.role !== "assistant") fail(404, "Assistant message not found");
    const content = entry.message.content;
    const block: unknown = Array.isArray(content) ? content[blockIndex] : undefined;
    if (!isRecord(block) || block.type !== "thinking" || typeof block.thinking !== "string") fail(404, "Thinking block not found");
    return c.json({ thinking: block.thinking });
  });

  app.get("/api/sessions/:id/entries/:entryId/tool-result-image", async (c) => {
    const { id, entryId } = params(c);
    const { blockIndex } = readQuery(c, BlockQuery);
    const entry = await entryOf(id, entryId);
    if (!entry || entry.type !== "message" || entry.message?.role !== "toolResult") fail(404, "Tool result not found");
    const content = entry.message.content;
    const image = base64Image(Array.isArray(content) ? content[blockIndex] : undefined);
    if (!image) fail(404, "Tool result image not found");
    // Only raster types: an SVG could carry script.
    if (!TOOL_RESULT_IMAGE_MIMES.has(image.mime)) fail(415, "Unsupported image type");
    const bytes = decodeBounded(image.data);
    if (!bytes) fail(413, "Invalid or oversized image data");
    return new Response(bytes, {
      headers: {
        "Content-Type": image.mime,
        "Content-Length": String(bytes.byteLength),
        "X-Content-Type-Options": "nosniff",
        // pi only appends: an entry's block names these bytes for good.
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    });
  });
}

function base64Image(block: unknown): { data: string; mime: string } | undefined {
  if (!isRecord(block) || block.type !== "image") return undefined;
  if (typeof block.data === "string" && typeof block.mimeType === "string") return { data: block.data, mime: block.mimeType };
  const source = block.source;
  if (isRecord(source) && source.type === "base64" && typeof source.data === "string" && typeof source.media_type === "string") return { data: source.data, mime: source.media_type };
  return undefined;
}

/** Decodes strict base64 no larger than the limit, checked before allocating. */
function decodeBounded(data: string): Uint8Array<ArrayBuffer> | undefined {
  if (!data || data.length > Math.ceil((MAX_TOOL_RESULT_IMAGE_BYTES * 4) / 3) + 4 || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return undefined;
  const bytes = Buffer.from(data, "base64");
  if (bytes.length === 0 || bytes.length > MAX_TOOL_RESULT_IMAGE_BYTES) return undefined;
  const copy = new Uint8Array(new ArrayBuffer(bytes.length));
  copy.set(bytes);
  return copy;
}

/** A remote session's sandbox as its PC reported it (undefined for a local session: its file says). */
function remoteSandbox(ctx: ServerContext, id: string): { sandbox?: { enabled: true; network: true } } | undefined {
  if (!ctx.remote?.ownsSession(id)) return undefined;
  return ctx.remote.rights(id)?.sandbox ? { sandbox: { enabled: true, network: true } } : {};
}
