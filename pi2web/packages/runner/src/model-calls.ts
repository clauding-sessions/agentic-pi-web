// The orchestrator's models for this PC's pi (T12.6, PLAN §7.6). A session
// started with an offer gives it to its bridge, which registers the models in
// pi; each request then comes here over the bridge: the transcript in pieces,
// then the call. The runner opens one model channel per call, sends the
// request and hands the response's events to pi as they come. No key is
// here: the orchestrator's pi resolves it and keeps it.
//
// Without a connection a call waits for one (PLAN §7.9: the run goes on, so
// its next request waits like a dialog). A connection that drops mid-response
// ends the call with "Connection lost", which pi retries; the request is not
// resumed.
import { BridgeError } from "@pi2web/bridge/channel";
import { MAX_MODEL_CONTEXT_CHARS, MODEL_CONTEXT_PART_CHARS } from "@pi2web/bridge";
import { CHANNELS, LIMITS, ModelCallOptionsSchema, ModelIdSchema, ProviderIdSchema, type ModelToRunner } from "@pi2web/remote-protocol";
import { Link, type LinkTiming } from "@pi2web/remote-tls";
import { z } from "zod";
import { ChannelRefused, type OpenedChannel } from "./channel.ts";

const CallParams = z.strictObject({ id: z.string().regex(/^[\w-]{1,64}$/), provider: ProviderIdSchema, modelId: ModelIdSchema, options: ModelCallOptionsSchema });
const ContextParams = z.strictObject({ id: z.string().regex(/^[\w-]{1,64}$/), part: z.string().max(MODEL_CONTEXT_PART_CHARS) });
/** Transcripts arriving per session at once. */
const MAX_PENDING = 8;

export interface ModelCallsOptions {
  /** Opens a model channel; rejects while there is no connection to the orchestrator. */
  open(callId: string): Promise<OpenedChannel>;
  /** Resolves when the control channel is up; rejects when `signal` aborts. */
  connected(signal: AbortSignal): Promise<void>;
  timing?: Partial<LinkTiming>;
}

export interface CallTarget {
  /** One event of the response to pi; false when it could not be sent. */
  event(id: string, event: unknown): boolean;
}

interface Pending {
  parts: string[];
  chars: number;
}

export class ModelCalls {
  private readonly options: ModelCallsOptions;
  private readonly cancels = new Map<string, AbortController>();
  /** Calls with an open channel; the orchestrator takes LIMITS.modelCalls per device. */
  private active = 0;
  private readonly queue: (() => void)[] = [];
  private nextChannel = 1;

  constructor(options: ModelCallsOptions) {
    this.options = options;
  }

  /** The bridge handlers of one session: its transcripts are its own. */
  session(target: CallTarget) {
    const pending = new Map<string, Pending>();
    return {
      context: (params: unknown) => {
        const parsed = ContextParams.safeParse(params);
        if (!parsed.success) throw new BridgeError("bad_request", "Invalid model request.");
        const { id, part } = parsed.data;
        let entry = pending.get(id);
        if (!entry) {
          if (pending.size >= MAX_PENDING) throw new BridgeError("busy", "Too many model requests.");
          pending.set(id, (entry = { parts: [], chars: 0 }));
        }
        entry.chars += part.length;
        if (entry.chars > MAX_MODEL_CONTEXT_CHARS) {
          pending.delete(id);
          throw new BridgeError("too_large", "The conversation is too large to send to the orchestrator's model.");
        }
        entry.parts.push(part);
        return {};
      },
      call: async (params: unknown) => {
        const parsed = CallParams.safeParse(params);
        if (!parsed.success) throw new BridgeError("bad_request", "Invalid model request.");
        const { id, ...request } = parsed.data;
        const entry = pending.get(id);
        pending.delete(id);
        let messages: unknown;
        try {
          messages = JSON.parse(entry ? entry.parts.join("") : "[]");
        } catch {
          throw new BridgeError("bad_request", "Invalid model request.");
        }
        if (!Array.isArray(messages) || messages.length > LIMITS.transcriptMessages) throw new BridgeError("bad_request", "Invalid model request.");
        const controller = new AbortController();
        this.cancels.set(id, controller);
        try {
          await this.run({ type: "call", ...request, context: { messages } }, controller.signal, (event) => target.event(id, event));
        } finally {
          this.cancels.delete(id);
        }
        return {};
      },
      cancel: (params: unknown) => {
        const id = (params as { id?: unknown } | undefined)?.id;
        if (typeof id === "string") {
          pending.delete(id);
          this.cancels.get(id)?.abort();
        }
        return {};
      },
    };
  }

  /** One call: wait for a connection and a free slot, open the channel, forward the events until the last. */
  private async run(call: Record<string, unknown>, signal: AbortSignal, forward: (event: unknown) => boolean): Promise<void> {
    await this.slot(signal);
    try {
      for (;;) {
        await this.options.connected(signal).catch(() => {
          throw new BridgeError("aborted", "Request was aborted.");
        });
        let opened: OpenedChannel;
        try {
          opened = await this.options.open(`m${this.nextChannel++}-${Date.now().toString(36)}`);
        } catch (error) {
          // Refused by the orchestrator: its short reason is the answer. Not reachable: wait for the next connection.
          if (error instanceof ChannelRefused && !["closed", "busy"].includes(error.reason)) throw new BridgeError("refused", error.message);
          if (signal.aborted) throw new BridgeError("aborted", "Request was aborted.");
          await new Promise((resolve) => setTimeout(resolve, 1_000).unref());
          continue;
        }
        return await this.follow(opened, call, signal, forward);
      }
    } finally {
      this.release();
    }
  }

  private follow(opened: OpenedChannel, call: Record<string, unknown>, signal: AbortSignal, forward: (event: unknown) => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      let ended = false;
      const finish = (error?: BridgeError) => {
        if (ended) return;
        ended = true;
        signal.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else resolve();
      };
      const link: Link<ModelToRunner> = new Link(opened.framed, {
        schema: CHANNELS.model.toRunner,
        timing: this.options.timing ?? {},
        onMessage: (message) => {
          if (message.type === "refused") {
            finish(new BridgeError("refused", message.message));
            return link.close("shutdown");
          }
          if (message.type !== "event") return;
          if (!forward(message.event)) {
            finish(new BridgeError("too_large", "The model's response is too large for pi's bridge."));
            return link.close("shutdown");
          }
          if (message.event.type === "done" || message.event.type === "error") {
            finish();
            link.close("shutdown");
          }
        },
        onClose: () => finish(new BridgeError("lost", signal.aborted ? "Request was aborted." : "Connection lost to the orchestrator.")),
      });
      const onAbort = () => {
        link.send({ type: "cancel" });
        // The orchestrator answers the cancel with the aborted end; a channel that hangs is closed after a moment.
        setTimeout(() => link.close("shutdown"), 2_000).unref();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      link.send(call);
      if (signal.aborted) onAbort();
    });
  }

  private slot(signal: AbortSignal): Promise<void> {
    if (this.active < LIMITS.modelCalls) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const take = () => {
        signal.removeEventListener("abort", give);
        this.active++;
        resolve();
      };
      const give = () => {
        const at = this.queue.indexOf(take);
        if (at >= 0) this.queue.splice(at, 1);
        reject(new BridgeError("aborted", "Request was aborted."));
      };
      this.queue.push(take);
      signal.addEventListener("abort", give, { once: true });
    });
  }

  private release(): void {
    this.active--;
    this.queue.shift()?.();
  }

  /** The runner stops: waiting and running calls end. */
  close(): void {
    for (const controller of this.cancels.values()) controller.abort();
  }
}
