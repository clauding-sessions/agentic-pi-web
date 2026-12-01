// A page of a session's history as the chat renders it: the active branch
// from a leaf back toward the root, capped by visible messages, converted to
// the chat's messages with their entry ids (for fork and navigation). Ported
// from Pi Web's lib/session-reader.ts (buildSessionContext and helpers).
import { getThinkingPreview, getTurnAnchors, type TurnAnchorMessage } from "@pi2web/shared/message-display";
import { withoutMessageSignatures } from "@pi2web/shared/message-signatures";
import { normalizeToolCalls } from "@pi2web/shared/normalize";
import type { SessionEntry } from "./files.ts";

export const MAX_TOOL_RESULT_IMAGE_BYTES = 10 * 1024 * 1024;
export const TOOL_RESULT_IMAGE_MIMES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/avif"]);

type Message = Record<string, unknown> & { role?: string };

export interface SessionContext {
  messages: Message[];
  entryIds: string[];
  oldestEntryId: string | null;
  hasMore: boolean;
  turnsBefore: number;
  thinkingLevel: string;
  model: { provider: string; modelId: string } | null;
}

export interface BuildContextOptions {
  deferThinking?: boolean;
  deferToolResultImages?: boolean;
  tail?: number;
  excludeLeaf?: boolean;
  /** For the lazy URLs of historical tool-result images. */
  sessionId?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Entries that render as a message of their own: they spend the `tail` budget, tool traffic does not. */
function countsTowardTail(entry: SessionEntry): boolean {
  if (entry.type === "compaction") return true;
  const role = entry.type === "message" ? entry.message?.role : undefined;
  return role === "user" || role === "assistant";
}

/** A page of tool traffic with few visible messages is still bounded. */
const rawWindowCap = (tail: number) => Math.max(200, tail * 6);

function indexById(entries: SessionEntry[]): Map<string, SessionEntry> {
  const byId = new Map<string, SessionEntry>();
  for (const e of entries) byId.set(e.id, e);
  return byId;
}

/**
 * The chain from `leafId` toward the root, at most `tail` visible entries,
 * oldest first. Iterative: a long linear session would overflow a recursion.
 */
export function sliceActiveBranch(entries: SessionEntry[], leafId: string | null, tail: number, excludeLeaf = false): SessionEntry[] {
  if (tail <= 0) return entries;
  const byId = indexById(entries);
  let leaf = leafId ? byId.get(leafId) : entries.at(-1);
  // Paging: `before` is the oldest entry already shown; the page starts at its parent.
  if (excludeLeaf) leaf = leaf?.parentId ? byId.get(leaf.parentId) : undefined;
  const chain: SessionEntry[] = [];
  const seen = new Set<string>();
  let visible = 0;
  const cap = rawWindowCap(tail);
  for (let current = leaf; current && !seen.has(current.id); current = current.parentId ? byId.get(current.parentId) : undefined) {
    seen.add(current.id);
    chain.push(current);
    if (countsTowardTail(current)) visible++;
    if (visible >= tail || chain.length >= cap) break;
  }
  return chain.reverse();
}

/** The branch's reasoning level and model: the latest change, else the last reply's model. */
export function getSessionSettings(entries: SessionEntry[], leafId?: string | null): Pick<SessionContext, "thinkingLevel" | "model"> {
  if (leafId === null) return { thinkingLevel: "off", model: null };
  const branch = sliceActiveBranch(entries, leafId ?? null, entries.length);
  let thinkingLevel: string | undefined;
  let changed: SessionContext["model"] | undefined;
  let replied: SessionContext["model"] | undefined;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (!entry) continue;
    if (thinkingLevel === undefined && entry.type === "thinking_level_change" && typeof entry.thinkingLevel === "string") thinkingLevel = entry.thinkingLevel;
    if (changed === undefined && entry.type === "model_change" && typeof entry.provider === "string" && typeof entry.modelId === "string") {
      changed = { provider: entry.provider, modelId: entry.modelId };
    }
    const message = entry.message;
    if (replied === undefined && entry.type === "message" && message?.role === "assistant" && typeof message.provider === "string" && typeof message.model === "string") {
      replied = { provider: message.provider, modelId: message.model };
    }
    if (thinkingLevel !== undefined && changed !== undefined) break;
  }
  return { thinkingLevel: thinkingLevel ?? "off", model: changed ?? replied ?? null };
}

export function buildSessionContext(entries: SessionEntry[], leafId?: string | null, options: BuildContextOptions = {}): SessionContext {
  const { tail, excludeLeaf } = options;
  const sliced = leafId === null ? [] : sliceActiveBranch(entries, leafId ?? null, tail && tail > 0 ? tail : entries.length, excludeLeaf);
  const hasMore = Boolean(tail && tail > 0 && sliced[0]?.parentId);
  const messages: Message[] = [];
  const entryIds: string[] = [];
  for (const entry of sliced) {
    const message = entryToUiMessage(entry, options);
    if (message) {
      messages.push(message);
      entryIds.push(entry.id);
    }
  }
  return {
    messages,
    entryIds,
    oldestEntryId: sliced[0]?.id ?? null,
    hasMore,
    turnsBefore: hasMore ? countTurnsBefore(entries, sliced) : 0,
    ...getSessionSettings(entries, leafId),
  };
}

/** What getTurnAnchors() reads of an entry, without converting its body. */
function turnAnchorShape(entry: SessionEntry): TurnAnchorMessage | null {
  switch (entry.type) {
    case "message":
      return entry.message?.role === "system" ? null : (entry.message as TurnAnchorMessage);
    case "compaction":
      return { role: "custom", customType: "compaction", display: true };
    case "branch_summary":
      return entry.summary ? { role: "user" } : null;
    case "custom_message":
      return { role: "custom", customType: typeof entry.customType === "string" ? entry.customType : undefined, display: entry.display === true };
    default:
      return null;
  }
}

/** The turns on the branch above a page, so the minimap keeps numbering as older pages load. */
function countTurnsBefore(entries: SessionEntry[], page: SessionEntry[]): number {
  const byId = indexById(entries);
  const above: TurnAnchorMessage[] = [];
  const seen = new Set<string>();
  const first = page[0];
  for (let current = first?.parentId ? byId.get(first.parentId) : undefined; current && !seen.has(current.id); current = current.parentId ? byId.get(current.parentId) : undefined) {
    seen.add(current.id);
    const shape = turnAnchorShape(current);
    if (shape) above.push(shape);
  }
  above.reverse();
  const shown = page.map(turnAnchorShape).filter((shape): shape is TurnAnchorMessage => shape !== null);
  const onBranch = getTurnAnchors([...above, ...shown]);
  const onPage = getTurnAnchors(shown);
  let turns = 0;
  onBranch.forEach((anchor, idx) => {
    if (anchor && (idx < above.length || !onPage[idx - above.length])) turns++;
  });
  return turns;
}

function base64ImageInfo(block: unknown): { bytes: number; mime?: string } | null {
  if (!isRecord(block) || block.type !== "image") return null;
  let data: string | undefined;
  let mime: string | undefined;
  if (typeof block.data === "string") {
    data = block.data;
    mime = typeof block.mimeType === "string" ? block.mimeType : undefined;
  } else if (isRecord(block.source) && block.source.type === "base64" && typeof block.source.data === "string") {
    data = block.source.data;
    mime = typeof block.source.media_type === "string" ? block.source.media_type : undefined;
  }
  if (!data) return null;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return { bytes: Math.max(0, Math.floor((data.length * 3) / 4) - padding), mime };
}

/** A tool result's images as links the browser loads when the card opens; the first page stays small. */
function deferToolResultImages(message: Message, sessionId: string | undefined, entryId: string): Message {
  if (message.role !== "toolResult" || !Array.isArray(message.content)) return message;
  let omitted = 0;
  let bytes = 0;
  const mimes = new Set<string>();
  const content = (message.content as unknown[]).flatMap((block, blockIndex) => {
    const image = base64ImageInfo(block);
    if (!image) return [block];
    if (sessionId && image.mime && TOOL_RESULT_IMAGE_MIMES.has(image.mime) && image.bytes > 0 && image.bytes <= MAX_TOOL_RESULT_IMAGE_BYTES) {
      const url = `/api/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryId)}/tool-result-image?blockIndex=${blockIndex}`;
      return [{ type: "image", source: { type: "url", media_type: image.mime, url } }];
    }
    omitted += 1;
    bytes += image.bytes;
    if (image.mime) mimes.add(image.mime);
    return [];
  });
  if (omitted === 0) return { ...message, content };
  const mimeText = mimes.size > 0 ? `: ${[...mimes].join(", ")}` : "";
  content.push({ type: "text", text: `[${omitted} tool result image${omitted === 1 ? "" : "s"} omitted from initial history payload${mimeText}, ~${bytes} bytes]` });
  return { ...message, content };
}

const timeOf = (entry: SessionEntry) => {
  const parsed = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
  return Number.isNaN(parsed) ? undefined : parsed;
};

/** An entry of the branch as a chat message; null for what the chat does not show. */
function entryToUiMessage(entry: SessionEntry, options: BuildContextOptions): Message | null {
  switch (entry.type) {
    case "message": {
      const stored = entry.message;
      // The transcript's system messages are provider input, never shown.
      if (!stored || stored.role === "system") return null;
      let message: Message = normalizeToolCalls(withoutMessageSignatures(stored as Message));
      if (options.deferToolResultImages) message = deferToolResultImages(message, options.sessionId, entry.id);
      if (message.role === "assistant" && typeof message.content === "string") message = { ...message, content: [{ type: "text", text: message.content }] };
      if (!options.deferThinking || message.role !== "assistant" || !Array.isArray(message.content)) return message;
      return {
        ...message,
        content: (message.content as unknown[]).map((block) =>
          isRecord(block) && block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim() !== ""
            ? { ...block, thinking: getThinkingPreview(block.thinking), deferred: true }
            : block,
        ),
      };
    }
    case "compaction":
      return {
        role: "custom",
        customType: "compaction",
        content: entry.summary,
        display: true,
        details: { tokensBefore: entry.tokensBefore, firstKeptEntryId: entry.firstKeptEntryId },
        timestamp: timeOf(entry),
      };
    case "branch_summary":
      return entry.summary
        ? { role: "user", content: `*The conversation briefly explored another branch and returned with this summary:*\n\n${String(entry.summary)}`, timestamp: timeOf(entry) }
        : null;
    case "custom_message":
      return { role: "custom", customType: entry.customType, content: entry.content, display: entry.display, details: entry.details, timestamp: timeOf(entry) };
    default:
      return null;
  }
}
