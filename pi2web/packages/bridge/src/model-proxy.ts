// The orchestrator's models in a remote PC's pi (T12.6, PLAN §7.6). When the
// runner says the device uses them, the bridge registers each offered provider
// under its own id, with the offered models and a stream function of its own:
// a request goes to the runner as the transcript's JSON text in pieces and a
// call, and the response's events come back (model-events.ts). No credential
// is here: the API key the provider entry needs is a fixed placeholder, and
// whatever key pi resolves for the request stays in pi (pickOptions).
import { BridgeError, type Peer } from "./channel.ts";
import { ResponseBuilder, pickOptions, type WireEvent } from "./model-events.ts";
import type { ExtensionApi, ExtensionContext, ModelView, StreamSimpleView } from "./pi-api.ts";
import { MAX_MODEL_CONTEXT_CHARS, MODEL_CONTEXT_PART_CHARS, MODEL_EVENT, TO_SERVER } from "./protocol.ts";

/** The api name of the proxied models: pi uses the registered stream function only for models of this api. */
export const PROXY_API = "pi2web-orchestrator";
/** Never contacted: the requests go over the bridge. A model entry needs a base URL. */
const PROXY_BASE_URL = "https://orchestrator.pi2web.invalid";
/** The runner may wait long for its orchestrator; the request ends with its last event. */
const CALL_WAIT_MS = 2_147_483_647;

interface OfferedProvider {
  id: string;
  models: Omit<ModelView, "provider" | "api">[];
}

function parseOffer(value: unknown): OfferedProvider[] {
  const providers = (value as { providers?: unknown } | undefined)?.providers;
  if (!Array.isArray(providers)) return [];
  return providers.filter((p): p is OfferedProvider => typeof p?.id === "string" && Array.isArray(p.models) && p.models.length > 0);
}

let nextCall = 1;

const zeroUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });

/** One request: send it, follow its events; Stop in pi ends it at once and tells the runner. */
export function proxyStream(peer: Peer, calls: Map<string, ResponseBuilder>): StreamSimpleView {
  return (model, context, options) => {
    const id = `m${process.pid}-${nextCall++}`;
    const builder = new ResponseBuilder(() => ({ role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: zeroUsage(), stopReason: "error", timestamp: Date.now() }));
    const signal = options?.signal;
    const stop = () => {
      builder.fail("aborted", "Request was aborted.");
      calls.delete(id);
      void peer.request(TO_SERVER.modelCancel, { id }).catch(() => undefined);
    };
    if (signal?.aborted) {
      builder.fail("aborted", "Request was aborted.");
      return builder.stream;
    }
    signal?.addEventListener("abort", stop, { once: true });
    calls.set(id, builder);
    void (async () => {
      const text = JSON.stringify(context.messages);
      if (text.length > MAX_MODEL_CONTEXT_CHARS) throw new BridgeError("too_large", "The conversation is too large to send to the orchestrator's model.");
      for (let at = 0; at < text.length; at += MODEL_CONTEXT_PART_CHARS) {
        await peer.request(TO_SERVER.modelContext, { id, part: text.slice(at, at + MODEL_CONTEXT_PART_CHARS) });
      }
      // Answered after the last event, which arrives before it on the same channel.
      await peer.request(TO_SERVER.modelCall, { id, provider: model.provider, modelId: model.id, options: pickOptions(options) }, CALL_WAIT_MS);
      builder.fail("error", "Connection lost: the model response ended early.");
    })().catch((error: unknown) => {
      // "Connection lost" is a transient failure pi retries; a refusal is the runner's own short text.
      builder.fail("error", error instanceof BridgeError && error.code !== "closed" ? error.message : "Connection lost to the Pi2Web runner.");
      calls.delete(id);
    });
    void builder.stream.result().then(() => {
      signal?.removeEventListener("abort", stop);
      calls.delete(id);
    });
    return builder.stream;
  };
}

/**
 * Asks the runner for the orchestrator's models and registers them; false when the device uses its own logins.
 * A resumed session's model is one of them, which pi could not restore before they existed: it is restored now.
 */
export async function registerModelProxy(pi: ExtensionApi, peer: Peer, ctx: Pick<ExtensionContext, "model" | "modelRegistry" | "sessionManager">): Promise<boolean> {
  let providers: OfferedProvider[];
  try {
    providers = parseOffer(await peer.request(TO_SERVER.modelOffer));
  } catch {
    return false;
  }
  if (providers.length === 0) return false;
  const calls = new Map<string, ResponseBuilder>();
  peer.onEvent((name, data) => {
    if (name !== MODEL_EVENT) return;
    const { id, event } = (data ?? {}) as { id?: unknown; event?: unknown };
    const builder = typeof id === "string" ? calls.get(id) : undefined;
    if (!builder || typeof (event as WireEvent | undefined)?.type !== "string") return;
    if (!builder.apply(event as WireEvent)) builder.fail("error", "The orchestrator sent a broken model response.");
  });
  peer.onClose(() => {
    for (const builder of calls.values()) builder.fail("error", "Connection lost to the Pi2Web runner.");
    calls.clear();
  });
  const streamSimple = proxyStream(peer, calls);
  for (const provider of providers) {
    pi.registerProvider(provider.id, {
      api: PROXY_API,
      apiKey: PROXY_API,
      baseUrl: PROXY_BASE_URL,
      models: provider.models.map((model) => ({ ...model, api: PROXY_API })),
      streamSimple,
    });
  }
  await restoreSessionModel(pi, ctx, new Set(providers.map((p) => p.id)));
  return true;
}

interface BranchEntry {
  type?: unknown;
  provider?: unknown;
  modelId?: unknown;
  thinkingLevel?: unknown;
  message?: { role?: unknown; provider?: unknown; model?: unknown };
}

/** The session's model as pi picks it on resume (its last model change, else its last answer's model), and its thinking level. */
export function sessionSelection(branch: readonly unknown[]): { provider: string; modelId: string; thinkingLevel?: string } | undefined {
  let selection: { provider: unknown; modelId: unknown } | undefined;
  let thinkingLevel: unknown;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = (branch[i] ?? {}) as BranchEntry;
    if (thinkingLevel === undefined && entry.type === "thinking_level_change") thinkingLevel = entry.thinkingLevel;
    if (selection) continue;
    if (entry.type === "model_change") selection = { provider: entry.provider, modelId: entry.modelId };
    else if (entry.type === "message" && entry.message?.role === "assistant") selection = { provider: entry.message.provider, modelId: entry.message.model };
  }
  if (typeof selection?.provider !== "string" || typeof selection.modelId !== "string") return undefined;
  return { provider: selection.provider, modelId: selection.modelId, ...(typeof thinkingLevel === "string" ? { thinkingLevel } : {}) };
}

async function restoreSessionModel(pi: ExtensionApi, ctx: Pick<ExtensionContext, "model" | "modelRegistry" | "sessionManager">, proxied: ReadonlySet<string>): Promise<void> {
  const wanted = sessionSelection(ctx.sessionManager.getBranch());
  if (!wanted || !proxied.has(wanted.provider)) return;
  if (ctx.model?.provider === wanted.provider && ctx.model.id === wanted.modelId) return;
  const model = ctx.modelRegistry.find(wanted.provider, wanted.modelId);
  if (!model) return;
  try {
    await pi.setModel(model);
    if (wanted.thinkingLevel) pi.setThinkingLevel(wanted.thinkingLevel);
  } catch {
    // pi keeps the model it has; the user picks another.
  }
}
