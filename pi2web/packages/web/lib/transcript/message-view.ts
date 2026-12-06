// A transcript message's model: its text, images, time and model name, and the stats line under
// an answer. Nothing here touches React; components/message-view/ draws what these return.
import { formatNoticeTokens } from "@pi2web/shared/transcript-notices";
import type { AgentMessage, AssistantMessage, CustomMessage, ImageContent, TextContent, ToolResultMessage, UserMessage } from "@/lib/types";
import { recordedMs } from "@/lib/transcript/turn-duration";

/** Below this a tool card shows no time: it would read 0.0s on every quick read or search. */
export const TOOL_DURATION_MIN_MS = 100;

/** A size as the large-message notice names it: 12 B, 4 KB, 1.2 MB. */
export function formatMessageBytes(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`;
  if (n >= 1_000) return `${Math.round(n / 1_000)} KB`;
  return `${n} B`;
}

/** The name an answer's model goes by: its configured name, or `provider/model`. */
export function getModelDisplayName(
  provider: string,
  responseModel: string,
  modelNames?: Record<string, string>,
): string {
  const normalizedProvider = provider.toLowerCase();
  const normalizedResponse = responseModel.toLowerCase();
  const configured = Object.entries(modelNames ?? {}).flatMap(([key, name]) => {
    const separator = key.indexOf(":");
    return separator > 0 && key.slice(0, separator).toLowerCase() === normalizedProvider
      ? [{ id: key.slice(separator + 1).toLowerCase(), name }]
      : [];
  });
  return configured.find((model) => model.id === normalizedResponse)?.name
    ?? configured.find((model) => normalizedResponse.endsWith(`/${model.id}`))?.name
    ?? Object.entries(modelNames ?? {}).find(([key]) => key.toLowerCase() === normalizedResponse)?.[1]
    ?? `${provider}/${responseModel}`;
}

/** A message's time: the clock today, with the date before it on another day. */
export function formatTime(ts?: number): string | null {
  if (!ts) return null;
  const d = new Date(ts);
  const now = new Date();
  const isToday = d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (isToday) return time;
  const date = d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() !== now.getFullYear() ? "numeric" : undefined });
  return `${date} ${time}`;
}

/** The message with its first text block replaced by `text` and any other text blocks dropped. */
export function replaceUserMessageText(message: UserMessage, text: string): UserMessage {
  if (typeof message.content === "string") return { ...message, content: text };

  const content: Array<TextContent | ImageContent> = [];
  let replaced = false;
  for (const block of message.content) {
    if (block.type !== "text") {
      content.push(block);
      continue;
    }
    if (!replaced) {
      content.push({ ...block, text });
      replaced = true;
    }
  }
  if (!replaced) content.unshift({ type: "text", text });
  return { ...message, content };
}

/** Whether the entries of the message's own tool calls are the same in both maps. */
export function haveSameRelevantToolEntries<T>(
  message: AgentMessage,
  previous: ReadonlyMap<string, T> | undefined,
  next: ReadonlyMap<string, T> | undefined,
): boolean {
  if (previous === next || message.role !== "assistant") return true;
  for (const block of (message as AssistantMessage).content ?? []) {
    if (block.type === "toolCall" && previous?.get(block.toolCallId) !== next?.get(block.toolCallId)) {
      return false;
    }
  }
  return true;
}

/** A message's text blocks joined by line breaks. */
export function getMessageText(content: CustomMessage["content"] | UserMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .filter((b): b is TextContent => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

/**
 * A user message's text with its line endings as `\n`. Session files can hold `\r\n` or a lone
 * `\r` (#680), which Chrome draws as a space even in pre-wrap text. Copy uses this text too; the
 * session file keeps the original endings.
 */
export function userMessageText(message: UserMessage): string {
  return getMessageText(message.content).replace(/\r\n?/g, "\n");
}

export function getMessageImages(content: CustomMessage["content"] | UserMessage["content"]): ImageContent[] {
  if (typeof content === "string") return [];
  return content.filter((b): b is ImageContent => b.type === "image");
}

/**
 * An image block's URL. lib/types.ts's ImageContent has `{ source: { type, data, media_type, url } }`;
 * pi-ai's on-disk format is a flat `{ data, mimeType }`. Both are read.
 */
export function imageSource(img: ImageContent): string {
  const flat = img as unknown as { data?: string; mimeType?: string };
  if (img.source) {
    return img.source.type === "base64"
      ? `data:${img.source.media_type};base64,${img.source.data}`
      : img.source.url ?? "";
  }
  return flat.data ? `data:${flat.mimeType};base64,${flat.data}` : "";
}

export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** An extension message's title: its custom type. */
export function formatCustomType(type: string): string {
  return type || "extension";
}

/** One count of the stats line; `before`/`after` are copied and read aloud, not shown. */
export interface StatPart {
  text: string;
  icon?: "up" | "down" | "clock";
  before?: string;
  after?: string;
}

/** pi's TUI footer: ↑1.2k ↓567 R8.9k W12 $0.0123, with its formatTokens(). */
export function formatUsage(usage: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: { total: number };
}): StatPart[] {
  const parts: StatPart[] = [];
  if (usage.input) parts.push({ icon: "up", before: "↑", text: formatNoticeTokens(usage.input) });
  if (usage.output) parts.push({ icon: "down", before: "↓", text: formatNoticeTokens(usage.output) });
  if (usage.cacheRead) parts.push({ text: `R${formatNoticeTokens(usage.cacheRead)}` });
  if (usage.cacheWrite) parts.push({ text: `W${formatNoticeTokens(usage.cacheWrite)}` });
  if (usage.cost?.total) parts.push({ text: `$${usage.cost.total.toFixed(4)}` });
  return parts;
}

/**
 * "took 12s" as a clock and "12s": the words around the time stay as hidden text, wherever the
 * language puts them.
 */
export function formatDurationPart(label: string, time: string): StatPart {
  const index = label.indexOf(time);
  if (index < 0) return { text: label };
  return { icon: "clock", before: label.slice(0, index), text: time, after: label.slice(index + time.length) };
}

/**
 * The stats line under an answer: its usage, led by "Stopped" when the run was stopped
 * ("Stopped · ↑1.2k ↓567 · 12s"), and the turn's time at the end.
 */
export function assistantStats(
  usage: AssistantMessage["usage"],
  stopped: { label: string } | null,
  turnTime: { label: string; time: string } | null,
): StatPart[] {
  const stats = usage ? formatUsage(usage) : [];
  if (stopped) stats.unshift({ text: stopped.label }, ...(stats.length > 0 ? [{ text: "·" }] : []));
  if (turnTime) {
    if (stats.length > 0) stats.push({ text: "·" });
    stats.push(formatDurationPart(turnTime.label, turnTime.time));
  }
  return stats;
}

/**
 * The thinking time of a completed message in whole seconds: the whole response's generation
 * time, which pi records since 1.1 (`durationMs`, from the request's start). Older messages only
 * have timestamps: the time since the previous message.
 */
export function thinkingSecondsFromFile(message: AssistantMessage, prevTimestamp: number | undefined): number | undefined {
  const ms = recordedMs(message.durationMs) ?? (message.timestamp && prevTimestamp ? message.timestamp - prevTimestamp : undefined);
  if (ms === undefined) return undefined;
  const secs = Math.round(ms / 1000);
  return secs > 0 ? secs : undefined;
}

/**
 * Tool call durations in milliseconds: the execution time pi records on each result since 1.1, as
 * the pi CLI's "Took" shows it. An older result only has timestamps, the result's minus this
 * message's (when its request started), which counts the model's generation too.
 */
export function toolCallDurations(toolResults: ReadonlyMap<string, ToolResultMessage> | undefined, messageTimestamp: number | undefined): Map<string, number> {
  const map = new Map<string, number>();
  if (!toolResults) return map;
  for (const [callId, result] of toolResults) {
    const ms = recordedMs(result.durationMs)
      ?? (result.timestamp && messageTimestamp ? result.timestamp - messageTimestamp : undefined);
    if (ms !== undefined && ms >= TOOL_DURATION_MIN_MS) map.set(callId, ms);
  }
  return map;
}

/** A tool's run time as the pi CLI's "Took" writes it: 2.4s, then 3m 5s, then 1h 2m 5s. */
export function formatToolDuration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const totalSeconds = Math.floor(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remainder = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${remainder}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${remainder}s`;
}

/** The colour of a streaming rate's badge, from slow (red) to fast (blue). */
export function tokenRateColor(tps: number): string {
  return tps >= 50 ? "#53b3cb" : tps >= 30 ? "#9bc53d" : tps >= 15 ? "#f9c22e" : "#e01a4f";
}
