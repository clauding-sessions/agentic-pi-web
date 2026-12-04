// A session's transcript as Markdown, for the Pi Session node (getTranscript, exportMarkdown):
// the active branch's user and assistant messages, text only. Tool calls appear by name; tool
// results, thinking and images are left out. Without `full`, the latest messages only.
import { sliceActiveBranch, type SessionEntry } from "@pi2web/session-files";

/** Messages in a transcript that is not a full export (the node's reply stays small). */
export const TRANSCRIPT_MESSAGE_LIMIT = 200;

export interface TranscriptMarkdown {
  markdown: string;
  messageCount: number;
  omittedMessages: number;
}

interface Block {
  type?: unknown;
  text?: unknown;
  name?: unknown;
}

function blocksOf(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  const parts: string[] = [];
  for (const block of content as Block[]) {
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "toolCall" && typeof block.name === "string") parts.push(`_Tool: ${block.name}_`);
  }
  return parts;
}

/** One message as a Markdown section, or undefined when it has nothing to show. */
function section(entry: SessionEntry): string | undefined {
  if (entry.type !== "message") return undefined;
  const role = entry.message?.role;
  if (role !== "user" && role !== "assistant") return undefined;
  const parts = blocksOf(entry.message?.content).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return undefined;
  return `## ${role === "user" ? "User" : "Assistant"}\n\n${parts.join("\n\n")}`;
}

export function transcriptMarkdown(entries: SessionEntry[], leafId: string | null, options: { full: boolean }): TranscriptMarkdown {
  const sections = sliceActiveBranch(entries, leafId, Number.MAX_SAFE_INTEGER)
    .map(section)
    .filter((text): text is string => text !== undefined);
  const omitted = options.full ? 0 : Math.max(0, sections.length - TRANSCRIPT_MESSAGE_LIMIT);
  const shown = omitted ? sections.slice(omitted) : sections;
  return { markdown: shown.join("\n\n"), messageCount: sections.length, omittedMessages: omitted };
}
