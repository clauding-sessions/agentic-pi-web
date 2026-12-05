// The orchestrator's side of the model proxy (T12.6): the server asks the
// control process's bridge to run a remote PC's request through pi's model
// registry, which resolves the credential inside pi; the key never reaches
// the server, let alone the PC. The transcript arrives in pieces first; the
// response's events go back without `partial` (model-events.ts), the last one
// `done` or `error`. Each request can be stopped.
import { BridgeError } from "./channel.ts";
import { toWire, type WireEvent } from "./model-events.ts";
import type { ModelRegistryView } from "./pi-api.ts";
import { MAX_MODEL_CONTEXT_CHARS, MODEL_CONTEXT_PART_CHARS } from "./protocol.ts";

/** Requests whose transcript is arriving or which stream at once; more are refused. */
const MAX_OPEN = 64;
const ID = /^[\w-]{1,64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

interface Pending {
  parts: string[];
  chars: number;
}

export class ModelSource {
  private readonly pending = new Map<string, Pending>();
  private readonly running = new Map<string, AbortController>();
  private readonly registry: () => ModelRegistryView;
  /** Sends one event to the server; false when it could not (closed, too large). */
  private readonly send: (id: string, event: WireEvent) => boolean;

  constructor(registry: () => ModelRegistryView, send: (id: string, event: WireEvent) => boolean) {
    this.registry = registry;
    this.send = send;
  }

  context(params: unknown): Record<string, never> {
    const { id, part } = (params ?? {}) as { id?: unknown; part?: unknown };
    if (typeof id !== "string" || !ID.test(id) || typeof part !== "string" || part.length > MODEL_CONTEXT_PART_CHARS) throw new BridgeError("bad_request", "Invalid model request.");
    let entry = this.pending.get(id);
    if (!entry) {
      if (this.pending.size + this.running.size >= MAX_OPEN || this.running.has(id)) throw new BridgeError("busy", "Too many model requests.");
      this.pending.set(id, (entry = { parts: [], chars: 0 }));
    }
    entry.chars += part.length;
    if (entry.chars > MAX_MODEL_CONTEXT_CHARS) {
      this.pending.delete(id);
      throw new BridgeError("too_large", "The conversation is too large.");
    }
    entry.parts.push(part);
    return {};
  }

  /** Starts the request; its events follow. Refusals before it starts come back as the request's error. */
  stream(params: unknown): Record<string, never> {
    const { id, provider, modelId, options } = (params ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !ID.test(id) || typeof provider !== "string" || typeof modelId !== "string" || !isRecord(options)) throw new BridgeError("bad_request", "Invalid model request.");
    const entry = this.pending.get(id);
    this.pending.delete(id);
    if (this.running.has(id) || this.running.size >= MAX_OPEN) throw new BridgeError("busy", "Too many model requests.");
    let messages: unknown;
    try {
      messages = JSON.parse(entry ? entry.parts.join("") : "[]");
    } catch {
      throw new BridgeError("bad_request", "Invalid model request.");
    }
    if (!Array.isArray(messages)) throw new BridgeError("bad_request", "Invalid model request.");
    const registry = this.registry();
    const model = registry.find(provider, modelId);
    if (!model) throw new BridgeError("not_found", `The orchestrator has no model ${provider}/${modelId}.`);
    const controller = new AbortController();
    let stream;
    try {
      // Only the options the protocol let through; the signal is this request's own.
      stream = registry.streamSimple(model, { messages }, { ...options, signal: controller.signal });
    } catch {
      // pi throws at once when the provider has no credential.
      throw new BridgeError("no_auth", `The orchestrator has no working login for ${provider}.`);
    }
    this.running.set(id, controller);
    void this.follow(id, stream, model).finally(() => this.running.delete(id));
    return {};
  }

  abort(params: unknown): Record<string, never> {
    const id = (params as { id?: unknown } | undefined)?.id;
    if (typeof id === "string") {
      this.pending.delete(id);
      this.running.get(id)?.abort();
    }
    return {};
  }

  /** The server went away: every request stops. */
  close(): void {
    this.pending.clear();
    for (const controller of this.running.values()) controller.abort();
  }

  private async follow(id: string, stream: AsyncIterable<WireEvent>, model: { api: string; provider: string; id: string }): Promise<void> {
    let ended = false;
    try {
      for await (const event of stream) {
        const wire = toWire(event);
        if (!wire) continue;
        ended = wire.type === "done" || wire.type === "error";
        if (!this.send(id, wire)) {
          this.running.get(id)?.abort();
          if (!ended) this.send(id, failure(model, "The model's response is too large to forward."));
          return;
        }
        if (ended) return;
      }
    } catch {
      // pi-ai turns failures into error events; a throw is pi's own trouble
    }
    if (!ended) this.send(id, failure(model, "The model's response ended early."));
  }
}

function failure(model: { api: string; provider: string; id: string }, errorMessage: string): WireEvent {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  return { type: "error", reason: "error", message: { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage, stopReason: "error", errorMessage, timestamp: Date.now() } };
}
