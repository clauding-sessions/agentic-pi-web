// One session: its first history page with its tree, info and totals, older
// pages, and the bodies a page left out (a thinking block, a tool result's
// image). Read from pi's file, plus what pi holds and has not written while it
// runs the session (live.ts).
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { latestToolSelection } from "@pi2web/bridge/tool-selection";
import { readNoticeSettings, TrustStore, type NoticeFlags } from "@pi2web/pi-config";
import { latestSandboxSetting } from "@pi2web/sandbox/setting";
import { ServiceError, type ServerContext } from "@pi2web/server";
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
import { isRemotePath } from "@pi2web/shared/remote-ids";
import { readLiveSession, type LiveSession } from "./live.ts";

export interface DetailOptions {
  force: boolean;
  tail?: number | undefined;
  tree?: "summary" | "full" | undefined;
  deferThinking: boolean;
  deferMedia: boolean;
}

export interface ContextOptions {
  leafId?: string | undefined;
  before?: string | undefined;
  tail?: number | undefined;
  deferThinking: boolean;
  deferMedia: boolean;
}

const DEFAULT_TAIL = 50;
const MAX_TAIL = 1000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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

export class SessionDetailService {
  readonly #ctx: ServerContext;
  readonly #catalog: SessionCatalog;

  constructor(ctx: ServerContext, catalog: SessionCatalog) {
    this.#ctx = ctx;
    this.#catalog = catalog;
  }

  /** The session's first history page, its tree, its row in the list and its totals. */
  async detail(id: string, options: DetailOptions) {
    const ctx = this.#ctx;
    const catalog = this.#catalog;
    if (options.force) catalog.invalidate();
    const session = await this.#load(id);
    const { entries, leafId, header, name } = session.contents;
    const fullTree = projectTree(buildTree(entries));
    const tail = Math.min(options.tail ?? DEFAULT_TAIL, MAX_TAIL);
    const notices = await noticeSettings(ctx, header.cwd);
    const context = attachTranscriptNotices(buildSessionContext(entries, leafId, {
      deferThinking: options.deferThinking,
      deferToolResultImages: options.deferMedia,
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
    return {
      sessionId: id,
      filePath: session.path,
      info,
      leafId,
      tree: options.tree === "summary" ? toSummaryTree(fullTree) : fullTree,
      ...(options.tree === "summary" ? { treeFormat: "summary" as const } : {}),
      snapshotRevision: await revision(session, notices),
      context,
      stats,
      totalActiveMs: computeSessionTotalActiveMs(own),
      // The composer's tool preset when the session pins one (T7.4).
      ...(toolNames ? { toolNames } : {}),
      // The session's sandbox choice when it is on (T8.1); whether it starts is the bridge's to say.
      // A remote PC's sandbox is the PC's to set (PLAN E48): on when it requires one, with the network.
      ...(remoteSandbox(ctx, id) ?? (sandbox.enabled ? { sandbox } : {})),
    };
  }

  /** A page of a branch's history: up to `tail` entries ending at its leaf, or above `before`. */
  async contextPage(id: string, options: ContextOptions) {
    const { entries, leafId, header } = (await this.#load(id)).contents;
    // Without a leaf, pi's own; the answer names it.
    const branchLeafId = options.leafId ?? leafId;
    const tail = Math.min(options.tail ?? DEFAULT_TAIL, MAX_TAIL);
    const notices = sessionTranscriptNotices(entries, await noticeSettings(this.#ctx, header.cwd), branchLeafId);
    const context = attachTranscriptNotices(buildSessionContext(entries, options.before ?? branchLeafId, {
      deferThinking: options.deferThinking,
      deferToolResultImages: options.deferMedia,
      tail,
      // `before` is the oldest entry already shown: the page is its ancestors only.
      excludeLeaf: options.before !== undefined,
      sessionId: id,
    }), notices);
    return { context, tail, before: options.before ?? null, leafId: branchLeafId };
  }

  /** A thinking block the page deferred. */
  async thinking(id: string, entryId: string, blockIndex: number): Promise<string> {
    const entry = await this.#entry(id, entryId);
    if (!entry || entry.type !== "message" || entry.message?.role !== "assistant") throw new ServiceError("not_found", "Assistant message not found");
    const content = entry.message.content;
    const block: unknown = Array.isArray(content) ? content[blockIndex] : undefined;
    if (!isRecord(block) || block.type !== "thinking" || typeof block.thinking !== "string") throw new ServiceError("not_found", "Thinking block not found");
    return block.thinking;
  }

  /** A tool result's image the page deferred: raster types only (an SVG could carry script), bounded in size. */
  async toolResultImage(id: string, entryId: string, blockIndex: number): Promise<{ mime: string; bytes: Uint8Array<ArrayBuffer> }> {
    const entry = await this.#entry(id, entryId);
    if (!entry || entry.type !== "message" || entry.message?.role !== "toolResult") throw new ServiceError("not_found", "Tool result not found");
    const content = entry.message.content;
    const image = base64Image(Array.isArray(content) ? content[blockIndex] : undefined);
    if (!image) throw new ServiceError("not_found", "Tool result image not found");
    if (!TOOL_RESULT_IMAGE_MIMES.has(image.mime)) throw new ServiceError("unsupported", "Unsupported image type");
    const bytes = decodeBounded(image.data);
    if (!bytes) throw new ServiceError("too_large", "Invalid or oversized image data");
    return { mime: image.mime, bytes };
  }

  async #load(id: string): Promise<LiveSession> {
    const session = await readLiveSession(this.#ctx, id);
    if (!session) throw new ServiceError("not_found", "Session not found");
    return session;
  }

  /** One entry, from the file without reading a large one whole, else from pi while it runs the session. */
  async #entry(id: string, entryId: string): Promise<SessionEntry | undefined> {
    const session = await this.#load(id);
    if (session.path) {
      const entry = await readSessionEntry(session.path, entryId);
      if (entry || !session.live) return entry;
    }
    return session.contents.entries.find((e) => e.id === entryId);
  }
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
