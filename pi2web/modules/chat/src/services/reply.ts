// The assistant reply being written, rebuilt from pi's delta-only events.
// RPC has no "current message" query, so a page that connects mid-reply gets
// this as a `message_start` snapshot, as Pi Web's server sent the SDK's own.
// Blocks keep pi's shape (`partialJson` while a call's arguments stream); the
// browser normalizes them (lib/normalize.ts there).

type Block = Record<string, unknown> & { type: string };
type Message = Record<string, unknown> & { content: Block[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class ReplyBuilder {
  private message: Message | undefined;

  /** The reply so far; undefined between replies. */
  get current(): Message | undefined {
    return this.message;
  }

  /** The id and name of the tool call at a content index. */
  toolCall(index: number): { id: string; toolName: string } | undefined {
    const block = this.message?.content[index];
    return block?.type === "toolCall" && typeof block.id === "string" && typeof block.name === "string"
      ? { id: block.id, toolName: block.name }
      : undefined;
  }

  /** Follows one pi event; everything but a reply's events passes by. */
  apply(event: { type: string } & Record<string, unknown>): void {
    if (event.type === "message_start" && isRecord(event.message) && event.message.role === "assistant") {
      const content = Array.isArray(event.message.content) ? (event.message.content as Block[]) : [];
      this.message = { ...event.message, content: [...content] };
    } else if (event.type === "message_end" && isRecord(event.message) && event.message.role === "assistant") {
      this.message = undefined;
    } else if (event.type === "agent_end") {
      this.message = undefined;
    } else if (event.type === "message_update" && this.message && isRecord(event.assistantMessageEvent)) {
      this.update(this.message.content, event.assistantMessageEvent);
    }
  }

  private update(content: Block[], delta: Record<string, unknown>): void {
    const index = delta.contentIndex;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 10_000) return;
    const block = content[index];
    const text = typeof delta.delta === "string" ? delta.delta : "";
    switch (delta.type) {
      case "text_start":
        content[index] = { type: "text", text: "" };
        return;
      case "text_delta":
        if (block?.type === "text") content[index] = { ...block, text: String(block.text ?? "") + text };
        return;
      case "text_end":
        content[index] = { ...(block?.type === "text" ? block : {}), type: "text", text: delta.content };
        return;
      case "thinking_start":
        content[index] = { type: "thinking", thinking: "" };
        return;
      case "thinking_delta":
        if (block?.type === "thinking") content[index] = { ...block, thinking: String(block.thinking ?? "") + text };
        return;
      case "thinking_end":
        content[index] = { ...(block?.type === "thinking" ? block : {}), type: "thinking", thinking: delta.content };
        return;
      case "toolcall_start":
        content[index] = { type: "toolCall", id: delta.id, name: delta.toolName, arguments: {}, partialJson: "" };
        return;
      case "toolcall_delta":
        if (block?.type === "toolCall") content[index] = { ...block, partialJson: String(block.partialJson ?? "") + text };
        return;
      case "toolcall_end":
        if (isRecord(delta.toolCall)) content[index] = { ...(delta.toolCall as Block), type: "toolCall" };
        return;
    }
  }
}
