// The orchestrator's models for remote PCs (T12.6, PLAN §7.6). A device in
// the "orchestrator" mode gets the offer with each new session; its pi sends
// each request over a model channel, and this side runs it through the pi of
// the control process (its bridge's ModelSource), which resolves the
// credential and keeps it: no key, header or URL of a provider leaves this
// machine. The response's events go back as they come; the final message's
// usage is recorded for the device. A device past its monthly budget
// (ModelSettings, T11.1/6) gets no new call; one already running finishes.
//
// The offer lists only what pi needs to show and size a model: ids, names,
// reasoning levels, inputs, prices, limits.
import { MODEL_CONTEXT_PART_CHARS, MODEL_EVENT, TO_BRIDGE } from "@pi2web/bridge";
import { getAvailableModels, type ModelInfo } from "@pi2web/pi-rpc";
import { globalSettingsPath, readSettingsLenient } from "@pi2web/pi-config";
import {
  CHANNELS,
  LIMITS,
  ModelOfferSchema,
  ModelStreamEventSchema,
  OfferedModelSchema,
  type ModelCall,
  type ModelOffer,
  type ModelToOrchestrator,
  type OfferedModel,
} from "@pi2web/remote-protocol";
import { Link, type DeviceRecord, type FramedSocket, type LinkTiming } from "@pi2web/remote-tls";
import type { ProcessManager } from "@pi2web/server";
import { z } from "zod";
import type { ModelSettings } from "../models/model-settings.ts";

const OFFER_TTL_MS = 30_000;
/** The runner sends its call right after the welcome. */
const CALL_WAIT_MS = 10_000;
const BRIDGE_WAIT_MS = 10_000;
/** The control process stays while a response streams: it is touched this often. */
const KEEP_MS = 30_000;

export interface ModelChoice {
  offer: ModelOffer;
  /** The model a new session starts with: pi's default here if offered, else the first. */
  defaultModel: { provider: string; modelId: string } | undefined;
}

export interface ModelProxyDeps {
  processes: ProcessManager;
  settings: ModelSettings;
  agentDir: string;
  timing?: Partial<LinkTiming>;
  audit(event: string, fields: Record<string, string>): void;
}

/** pi's model object as the offer carries it; undefined for one the offer cannot describe. */
export function offeredModel(model: ModelInfo): OfferedModel | undefined {
  const m = model as ModelInfo & { cost?: Record<string, unknown>; maxTokens?: unknown };
  const price = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
  const input = (m.input ?? ["text"]).filter((kind): kind is "text" | "image" => kind === "text" || kind === "image");
  const parsed = OfferedModelSchema.safeParse({
    id: m.id,
    name: m.name || m.id,
    reasoning: m.reasoning === true,
    ...(m.thinkingLevelMap ? { thinkingLevelMap: m.thinkingLevelMap } : {}),
    input: input.length > 0 ? input : ["text"],
    cost: { input: price(m.cost?.input), output: price(m.cost?.output), cacheRead: price(m.cost?.cacheRead), cacheWrite: price(m.cost?.cacheWrite) },
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
  });
  return parsed.success ? parsed.data : undefined;
}

/** The offer from pi's available models (providers with a working login), grouped by provider and bounded. */
export function buildOffer(models: readonly ModelInfo[]): ModelOffer {
  const providers = new Map<string, OfferedModel[]>();
  let count = 0;
  for (const model of models) {
    const offered = offeredModel(model);
    if (!offered || count >= LIMITS.offeredModels || !/^[\w.-]{1,100}$/.test(model.provider)) continue;
    const list = providers.get(model.provider) ?? [];
    if (!providers.has(model.provider) && providers.size >= LIMITS.offeredProviders) continue;
    providers.set(model.provider, list);
    list.push(offered);
    count++;
  }
  return ModelOfferSchema.parse({ providers: [...providers].map(([id, list]) => ({ id, models: list })) });
}

const offers = (offer: ModelOffer, provider: string, modelId: string) => offer.providers.some((p) => p.id === provider && p.models.some((m) => m.id === modelId));

export class ModelProxy {
  private readonly deps: ModelProxyDeps;
  private cached: { at: number; choice: Promise<ModelChoice> } | undefined;
  private readonly calls = new Map<string, number>();
  private nextId = 1;

  constructor(deps: ModelProxyDeps) {
    this.deps = deps;
  }

  /** What a device in the orchestrator mode gets; cached a moment, so a burst of starts asks pi once. */
  choice(): Promise<ModelChoice> {
    const now = Date.now();
    if (this.cached && now - this.cached.at < OFFER_TTL_MS) return this.cached.choice;
    const choice = this.load();
    this.cached = { at: now, choice };
    choice.catch(() => (this.cached = undefined));
    return choice;
  }

  private async load(): Promise<ModelChoice> {
    const proc = await this.deps.processes.control();
    const offer = buildOffer(await getAvailableModels(proc.client, { timeoutMs: 15_000 }));
    const settings = await readSettingsLenient(globalSettingsPath(this.deps.agentDir));
    const provider = typeof settings.defaultProvider === "string" ? settings.defaultProvider : undefined;
    const modelId = typeof settings.defaultModel === "string" ? settings.defaultModel : undefined;
    const first = offer.providers[0];
    const firstModel = first?.models[0];
    const defaultModel =
      provider && modelId && offers(offer, provider, modelId) ? { provider, modelId } : first && firstModel ? { provider: first.id, modelId: firstModel.id } : undefined;
    return { offer, defaultModel };
  }

  /** A model channel of `device`: refused unless the device uses this orchestrator's models, then one call. */
  accept(device: DeviceRecord, framed: FramedSocket, minor: number, track: (link: Link<{ type: string }>) => void, untrack: (link: Link<{ type: string }>) => void): void {
    if (this.deps.settings.mode(device.id) !== "orchestrator") {
      return framed.finish({ type: "refuse", reason: "not_allowed", message: "This PC uses its own logins, not the orchestrator's models." });
    }
    const budget = this.deps.settings.budgetReached(device.id);
    if (budget !== undefined) {
      return framed.finish({ type: "refuse", reason: "not_allowed", message: `This PC has used its monthly budget of ${budget} for the orchestrator's models; it starts again next month or with a higher budget in Settings › Remote.` });
    }
    const active = this.calls.get(device.id) ?? 0;
    if (active >= LIMITS.modelCalls) return framed.finish({ type: "refuse", reason: "busy", message: "Too many model requests of this PC." });
    this.calls.set(device.id, active + 1);
    framed.send({ type: "welcome", kind: "model", minor });
    framed.maxFrameBytes = CHANNELS.model.maxFrameBytes;

    const abort = new AbortController();
    let called = false;
    const waiting = setTimeout(() => link.close("protocol_error", "No model request arrived."), CALL_WAIT_MS);
    const link: Link<ModelToOrchestrator> = new Link(framed, {
      schema: CHANNELS.model.toOrchestrator,
      timing: this.deps.timing ?? {},
      onMessage: (message) => {
        if (message.type === "cancel") return abort.abort();
        if (message.type !== "call") return;
        if (called) return link.close("protocol_error", "One request per model channel.");
        called = true;
        clearTimeout(waiting);
        void this.run(device.id, message, link, abort.signal);
      },
      onClose: () => {
        clearTimeout(waiting);
        abort.abort();
        untrack(link);
        const left = (this.calls.get(device.id) ?? 1) - 1;
        if (left > 0) this.calls.set(device.id, left);
        else this.calls.delete(device.id);
      },
    });
    track(link);
  }

  /** One request through the control process's pi; ends with the response's last event or a refusal. */
  private async run(deviceId: string, call: ModelCall, link: Link<ModelToOrchestrator>, signal: AbortSignal): Promise<void> {
    const refuse = (message: string) => {
      link.send({ type: "refused", message });
      link.close("shutdown");
    };
    const { offer } = await this.choice().catch(() => ({ offer: { providers: [] } as ModelOffer }));
    if (!offers(offer, call.provider, call.modelId)) return refuse(`The orchestrator does not offer ${call.provider}/${call.modelId}.`);
    // A bridge that is not there (the control process restarts) is a lost connection: pi on the PC tries again.
    const proc = await this.deps.processes.control().catch(() => undefined);
    const bridge = proc?.bridge;
    if (!bridge || !(await bridge.waitConnected(BRIDGE_WAIT_MS))) return refuse("Connection lost to the orchestrator's pi.");
    if (signal.aborted) return;

    const id = `r${this.nextId++}`;
    let ended = false;
    const end = () => {
      ended = true;
      stopEvents();
      stopChange();
      clearInterval(keep);
      signal.removeEventListener("abort", onAbort);
    };
    const stopEvents = bridge.onEvent((name, data) => {
      if (name !== MODEL_EVENT || ended || (data as { id?: unknown } | null)?.id !== id) return;
      const parsed = ModelStreamEventSchema.safeParse((data as { event?: unknown }).event);
      if (!parsed.success) {
        end();
        void bridge.request(TO_BRIDGE.modelAbort, { id }, z.unknown()).catch(() => undefined);
        return refuse("The orchestrator's model sent a response the PC cannot use.");
      }
      link.send({ type: "event", event: parsed.data });
      if (parsed.data.type === "done" || parsed.data.type === "error") {
        end();
        this.deps.settings.record(deviceId, (parsed.data.message as { usage?: unknown }).usage);
      }
    });
    const stopChange = bridge.onChange((connected) => {
      if (connected || ended) return;
      end();
      refuse("Connection lost to the orchestrator's pi.");
    });
    const keep = setInterval(() => void this.deps.processes.control().catch(() => undefined), KEEP_MS);
    keep.unref();
    const onAbort = () => {
      if (ended) return;
      end();
      void bridge.request(TO_BRIDGE.modelAbort, { id }, z.unknown()).catch(() => undefined);
      // The runner gets the aborted end from its own side; this channel is done.
      link.close("shutdown");
    };
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      const text = JSON.stringify(call.context.messages);
      for (let at = 0; at < text.length && !ended; at += MODEL_CONTEXT_PART_CHARS) {
        await bridge.request(TO_BRIDGE.modelContext, { id, part: text.slice(at, at + MODEL_CONTEXT_PART_CHARS) }, z.unknown());
      }
      if (ended) return;
      await bridge.request(TO_BRIDGE.modelStream, { id, provider: call.provider, modelId: call.modelId, options: call.options }, z.unknown());
    } catch (error) {
      if (ended) return;
      end();
      const code = (error as { code?: unknown }).code;
      // The model source's refusals (no such model, no working login) are short texts for the user.
      const message = code === "not_found" || code === "no_auth" || code === "too_large" || code === "busy" ? (error as Error).message : "Connection lost to the orchestrator's pi.";
      if (code === "no_auth") this.deps.audit("model.refused", { deviceId, provider: call.provider, reason: "no_auth" });
      refuse(message);
    }
  }
}

