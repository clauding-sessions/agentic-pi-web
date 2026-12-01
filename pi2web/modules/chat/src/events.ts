// What the browser gets of pi's session events: pi's own events reshaped as
// Pi Web's server sent them (lib/agent-event-wire.ts there), so the copied UI
// reads them unchanged. Pure functions; the adapter and the stream use them.
// See docs/event-adapter.md.

export type ClientEvent = { type: string } & Record<string, unknown>;

/** How often a stream sends `{ type: "heartbeat" }` as data; the UI's watchdog counts them. */
export const HEARTBEAT_MS = 30_000;

/** Nested calls a codemode progress snapshot keeps; each snapshot repeats every call so far. */
export const CODEMODE_SNAPSHOT_CALL_LIMIT = 200;

const OMITTED = new Set([
  "turn_start",
  "turn_end",
  // An extension's custom entry, up to 1 MiB; nothing in the browser reads it.
  "entry_appended",
  // A `!` command's output per chunk: the adapter sends `bash_output` snapshots.
  "bash_execution_update",
]);

const SIGNATURE_FIELDS = ["thinkingSignature", "textSignature", "thoughtSignature"] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Provider signatures belong to the model's context, not to the browser's copy. */
export function withoutContentSignatures<T>(block: T): T {
  if (!isRecord(block) || !SIGNATURE_FIELDS.some((field) => Object.hasOwn(block, field))) return block;
  return Object.fromEntries(Object.entries(block).filter(([key]) => !(SIGNATURE_FIELDS as readonly string[]).includes(key))) as T;
}

export function withoutMessageSignatures<T>(message: T): T {
  if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content)) return message;
  let changed = false;
  const content = message.content.map((block: unknown) => {
    const slim = withoutContentSignatures(block);
    changed ||= slim !== block;
    return slim;
  });
  return changed ? ({ ...message, content } as T) : message;
}

/**
 * A tool call another tool made while it ran (`ctx.executeTool()`, which
 * codemode scripts use): pi gives it `parentToolCallId`. The parent's own
 * updates already report it.
 */
export function isNestedToolEvent(event: ClientEvent): boolean {
  return event.type.startsWith("tool_execution_") && typeof event.parentToolCallId === "string" && event.parentToolCallId !== "";
}

function truncateCodemodeSnapshot(partialResult: unknown): unknown {
  if (!isRecord(partialResult) || !isRecord(partialResult.details)) return partialResult;
  const calls = partialResult.details.calls;
  if (!Array.isArray(calls) || calls.length <= CODEMODE_SNAPSHOT_CALL_LIMIT) return partialResult;
  return {
    ...partialResult,
    details: {
      ...partialResult.details,
      calls: calls.slice(-CODEMODE_SNAPSHOT_CALL_LIMIT),
      omittedCalls: calls.length - CODEMODE_SNAPSHOT_CALL_LIMIT,
    },
  };
}

function toolEvent(event: ClientEvent): ClientEvent | null {
  const nested = isNestedToolEvent(event);
  const ids = { toolCallId: event.toolCallId, toolName: event.toolName };
  if (event.type === "tool_execution_start") {
    return nested ? { type: event.type, ...ids, parentToolCallId: event.parentToolCallId } : event;
  }
  if (event.type === "tool_execution_update") {
    if (nested) return null;
    const partialResult = event.toolName === "codemode" ? truncateCodemodeSnapshot(event.partialResult) : event.partialResult;
    return { type: event.type, ...ids, partialResult };
  }
  if (nested) return { type: event.type, ...ids, isError: event.isError, parentToolCallId: event.parentToolCallId };
  const result = isRecord(event.result)
    ? { result: { content: event.result.content, details: event.result.details, usage: event.result.usage } }
    : {};
  // pi's measured run time: the card shows it before the result message arrives.
  const durationMs = typeof event.durationMs === "number" ? { durationMs: event.durationMs } : {};
  return { type: event.type, ...ids, isError: event.isError, ...result, ...durationMs };
}

function messageUpdate(event: ClientEvent, toolCallIds: ToolCallIds): ClientEvent | null {
  if (!isRecord(event.assistantMessageEvent)) return null;
  let update: Record<string, unknown> = event.assistantMessageEvent;
  if ("toolCall" in update) {
    const toolCall = withoutContentSignatures(update.toolCall);
    if (toolCall !== update.toolCall) update = { ...update, toolCall };
  }
  if ("partial" in update) {
    const { partial: _partial, ...rest } = update;
    update = rest;
  }
  // RPC names a call only at its start; the UI's reducer also reads the names on deltas.
  if (update.type === "toolcall_delta" && typeof update.contentIndex === "number") {
    const call = toolCallIds(update.contentIndex);
    if (call) update = { ...update, ...call };
  }
  return { type: "message_update", assistantMessageEvent: update };
}

/** The id and name of the tool call at a content index of the reply being written. */
export type ToolCallIds = (contentIndex: number) => { id: string; toolName: string } | undefined;

/**
 * One pi event as the browser gets it, or null when it gets nothing of it.
 * `toolCallIds` names the calls of the reply being written.
 */
export function toClientEvent(event: ClientEvent, toolCallIds: ToolCallIds = () => undefined): ClientEvent | null {
  if (OMITTED.has(event.type)) return null;
  if (event.type === "message_start" || event.type === "message_end") {
    const role = isRecord(event.message) ? event.message.role : undefined;
    // The prompt and tool loadout pi appends as system messages: never shown, very large.
    if (role === "system") return null;
    // Others than a reply come as start and end back to back; the browser reads
    // only the start's role, and the body (an image read's base64) went out twice.
    if (event.type === "message_start" && role !== "assistant") return { type: "message_start", message: { role } };
    const message = withoutMessageSignatures(event.message);
    return message === event.message ? event : { ...event, message };
  }
  if (event.type === "message_update") return messageUpdate(event, toolCallIds);
  if (event.type.startsWith("tool_execution_")) return toolEvent(event);
  if (event.type === "agent_end") return { type: "agent_end" };
  return event;
}

/**
 * Whether a later event repairs this one when a slow client misses it: a
 * `*_delta` only extends a block its `*_end` replaces, a tool update or
 * `bash_output` carries the whole output so far. Starts and ends never drop.
 */
export function isDroppableEvent(data: unknown): boolean {
  if (!isRecord(data)) return false;
  if (data.type === "tool_execution_update" || data.type === "bash_output" || data.type === "heartbeat") return true;
  if (data.type !== "message_update" || !isRecord(data.assistantMessageEvent)) return false;
  const type = data.assistantMessageEvent.type;
  return typeof type === "string" && type.endsWith("_delta");
}
