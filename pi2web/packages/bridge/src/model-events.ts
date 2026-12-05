// A model response on the way between two pi processes (T12.6): pi-ai's
// stream events lose their `partial` (the response so far, which every event
// repeats) on the sending side, as pi-agent-core's streamProxy does, and the
// receiving side rebuilds it. Signatures of text and thinking blocks go with
// their end events; the final message goes whole with `done` or `error`. Only
// provider-neutral request options cross (pickOptions): never a key, a header,
// a URL or an environment.
import type { AssistantStreamView } from "./pi-api.ts";

export type WireEvent = { type: string } & Record<string, unknown>;
type Message = Record<string, unknown> & { content: Record<string, unknown>[] };

const LEVELS = new Set(["minimal", "low", "medium", "high", "xhigh", "max"]);
const RETENTION = new Set(["none", "short", "long"]);
const BUDGET_LEVELS = ["minimal", "low", "medium", "high"];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The request options that may leave the PC; anything else (apiKey, headers, signal, callbacks) stays. */
export function pickOptions(options: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!options) return out;
  const { temperature, maxTokens, reasoning, cacheRetention, sessionId, thinkingBudgets, toolChoice } = options;
  if (typeof temperature === "number" && temperature >= 0 && temperature <= 2) out.temperature = temperature;
  if (Number.isSafeInteger(maxTokens) && (maxTokens as number) > 0) out.maxTokens = maxTokens;
  if (typeof reasoning === "string" && LEVELS.has(reasoning)) out.reasoning = reasoning;
  if (typeof cacheRetention === "string" && RETENTION.has(cacheRetention)) out.cacheRetention = cacheRetention;
  if (typeof sessionId === "string" && /^[\w.:-]{1,200}$/.test(sessionId)) out.sessionId = sessionId;
  if (toolChoice === "auto" || toolChoice === "none") out.toolChoice = toolChoice;
  if (isRecord(thinkingBudgets)) {
    const budgets = Object.fromEntries(BUDGET_LEVELS.flatMap((level) => (Number.isSafeInteger(thinkingBudgets[level]) && (thinkingBudgets[level] as number) >= 0 ? [[level, thinkingBudgets[level]]] : [])));
    if (Object.keys(budgets).length > 0) out.thinkingBudgets = budgets;
  }
  return out;
}

/** The sending side: one of pi-ai's stream events without `partial`; undefined for an event it does not know. */
export function toWire(event: WireEvent): WireEvent | undefined {
  const partial = isRecord(event.partial) && Array.isArray(event.partial.content) ? (event.partial as Message) : undefined;
  const index = event.contentIndex;
  const block = typeof index === "number" ? partial?.content[index] : undefined;
  switch (event.type) {
    case "start":
      return partial ? { type: "start", message: { ...partial, content: [] } } : undefined;
    case "text_start":
    case "thinking_start":
      return { type: event.type, contentIndex: index };
    case "text_delta":
    case "thinking_delta":
    case "toolcall_delta":
      return { type: event.type, contentIndex: index, delta: event.delta };
    case "text_end":
    case "thinking_end": {
      const signature = block?.[event.type === "text_end" ? "textSignature" : "thinkingSignature"];
      return { type: event.type, contentIndex: index, ...(typeof signature === "string" ? { signature } : {}) };
    }
    case "toolcall_start":
      return { type: "toolcall_start", contentIndex: index, id: String(block?.id ?? ""), name: String(block?.name ?? "") };
    case "toolcall_end":
      return { type: "toolcall_end", contentIndex: index, toolCall: event.toolCall };
    case "done":
      return { type: "done", reason: event.reason, message: event.message };
    case "error":
      return { type: "error", reason: event.reason, message: event.error };
    default:
      return undefined;
  }
}

/** pi-ai's AssistantMessageEventStream, as far as pi's agent loop uses it: iterate the events, await the result. */
export class ModelEventStream implements AssistantStreamView {
  private readonly queue: WireEvent[] = [];
  private readonly waiting: ((next: IteratorResult<WireEvent>) => void)[] = [];
  private finished = false;
  private resolveResult!: (message: unknown) => void;
  private readonly final = new Promise<unknown>((resolve) => (this.resolveResult = resolve));

  get done(): boolean {
    return this.finished;
  }

  push(event: WireEvent): void {
    if (this.finished) return;
    if (event.type === "done" || event.type === "error") {
      this.finished = true;
      this.resolveResult(event.type === "done" ? event.message : event.error);
    }
    const waiter = this.waiting.shift();
    if (waiter) waiter({ value: event, done: false });
    else this.queue.push(event);
    if (this.finished) for (const w of this.waiting.splice(0)) w({ value: undefined, done: true });
  }

  async *[Symbol.asyncIterator](): AsyncIterator<WireEvent> {
    for (;;) {
      const next = this.queue.shift();
      if (next) yield next;
      else if (this.finished) return;
      else {
        const result = await new Promise<IteratorResult<WireEvent>>((resolve) => this.waiting.push(resolve));
        if (result.done) return;
        yield result.value;
      }
    }
  }

  result(): Promise<unknown> {
    return this.final;
  }
}

/** The receiving side: rebuilds the response so far and pushes pi-ai's events with `partial` into the stream. */
export class ResponseBuilder {
  private partial: Message | undefined;
  readonly stream = new ModelEventStream();
  private readonly fallback: () => Message;

  /** `fallback`: the message an error before `start` reports (the model's api, provider and id, no usage). */
  constructor(fallback: () => Message) {
    this.fallback = fallback;
  }

  /** False when the event does not fit the response so far; the caller then ends it with an error. */
  apply(event: WireEvent): boolean {
    if (this.stream.done) return true;
    if (event.type === "start") {
      if (this.partial || !isRecord(event.message)) return false;
      this.partial = { ...event.message, content: [] };
      this.stream.push({ type: "start", partial: this.partial });
      return true;
    }
    if (event.type === "done" || event.type === "error") {
      if (!isRecord(event.message)) return false;
      this.stream.push(event.type === "done" ? { type: "done", reason: event.reason, message: event.message } : { type: "error", reason: event.reason, error: event.message });
      return true;
    }
    const partial = this.partial;
    const index = event.contentIndex;
    if (!partial || typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || index > 10_000) return false;
    const block = partial.content[index];
    switch (event.type) {
      case "text_start":
        partial.content[index] = { type: "text", text: "" };
        break;
      case "thinking_start":
        partial.content[index] = { type: "thinking", thinking: "" };
        break;
      case "toolcall_start":
        partial.content[index] = { type: "toolCall", id: event.id, name: event.name, arguments: {} };
        break;
      case "text_delta":
      case "thinking_delta": {
        const key = event.type === "text_delta" ? "text" : "thinking";
        if (block?.type !== key || typeof event.delta !== "string") return false;
        block[key] = `${block[key] as string}${event.delta}`;
        break;
      }
      case "toolcall_delta":
        // The arguments arrive whole with toolcall_end; nothing on the PC shows them while they stream.
        if (block?.type !== "toolCall" || typeof event.delta !== "string") return false;
        break;
      case "text_end":
      case "thinking_end": {
        const key = event.type === "text_end" ? "text" : "thinking";
        if (block?.type !== key) return false;
        if (typeof event.signature === "string") block[key === "text" ? "textSignature" : "thinkingSignature"] = event.signature;
        this.stream.push({ type: event.type, contentIndex: index, content: block[key], partial });
        return true;
      }
      case "toolcall_end":
        if (block?.type !== "toolCall" || !isRecord(event.toolCall)) return false;
        partial.content[index] = event.toolCall;
        this.stream.push({ type: "toolcall_end", contentIndex: index, toolCall: event.toolCall, partial });
        return true;
      default:
        return false;
    }
    this.stream.push({ ...event, partial });
    return true;
  }

  /** Ends the response with an error (or an abort) unless it ended already. */
  fail(reason: "error" | "aborted", message: string): void {
    if (this.stream.done) return;
    const base = this.partial ?? this.fallback();
    this.stream.push({ type: "error", reason, error: { ...base, stopReason: reason, errorMessage: message } });
  }
}
