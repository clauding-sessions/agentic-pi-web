// Provider logins with pi's own flows (T6.2, T14.3): pi's ModelRuntime (an
// SDK export) runs the provider's login, the same code `pi auth login` runs,
// and stores the credential in auth.json under pi's lock. The server drives
// the interaction over the bridge: every step and question goes out as
// AUTH_EVENT, answers come back as `auth.answer`. A credential never crosses
// the bridge; an API key the server types in does, over the local socket.
import { randomUUID } from "node:crypto";
import { BridgeError } from "./channel.ts";
import type { ModelRegistryView } from "./pi-api.ts";
import type { AuthFlowEvent, AuthLoginRequest } from "./protocol.ts";

/** pi-ai's AuthPrompt and AuthEvent, as far as the bridge reads them. */
type AuthPrompt = { signal?: AbortSignal; type: string; message: string; placeholder?: string; options?: readonly { id: string; label: string }[] };
type AuthEvent = { type: string } & Record<string, unknown>;

export interface AuthInteraction {
  signal: AbortSignal;
  prompt(prompt: AuthPrompt): Promise<string>;
  notify(event: AuthEvent): void;
}

/** What the bridge needs of pi's ModelRuntime for a login (pi-runtime.ts creates it). */
export interface LoginRuntime {
  getProvider(id: string): unknown;
  registerNativeProvider(provider: unknown): void;
  registerProvider(id: string, config: unknown): void;
  login(providerId: string, type: "oauth" | "api_key", interaction: AuthInteraction, options: { getDeviceId: () => string }): Promise<unknown>;
}

export interface LoginHost {
  runtime(): Promise<LoginRuntime>;
  deviceId(): string;
  registry(): ModelRegistryView;
  notify(flowId: string, event: AuthFlowEvent): void;
}

const MAX_FLOWS = 4;
const MAX_TEXT = 2_000;
const text = (value: unknown) => (typeof value === "string" ? value.slice(0, MAX_TEXT) : "");

interface Flow {
  abort: AbortController;
  prompts: Map<string, { resolve: (value: string) => void; reject: (error: Error) => void }>;
}

export class AuthFlows {
  readonly #host: LoginHost;
  readonly #flows = new Map<string, Flow>();

  constructor(host: LoginHost) {
    this.#host = host;
  }

  async login(params: unknown): Promise<Record<string, never>> {
    const request = loginRequest(params);
    if (this.#flows.has(request.flowId)) throw new BridgeError("bad_request", "This login is already running.");
    if (this.#flows.size >= MAX_FLOWS) throw new BridgeError("busy", "Too many logins are open.");
    const runtime = await this.#host.runtime();
    adoptExtensionProvider(runtime, this.#host.registry(), request.providerId);
    if (!runtime.getProvider(request.providerId)) throw new BridgeError("not_found", `pi does not know the provider ${request.providerId}.`);
    const flow: Flow = { abort: new AbortController(), prompts: new Map() };
    this.#flows.set(request.flowId, flow);
    try {
      await runtime.login(request.providerId, request.type, this.#interaction(request.flowId, flow), { getDeviceId: () => this.#host.deviceId() });
      return {};
    } catch (error) {
      if (flow.abort.signal.aborted) throw new BridgeError("cancelled", "The login was cancelled.");
      throw new BridgeError("failed", error instanceof Error && error.message ? error.message.slice(0, 300) : "The login failed.");
    } finally {
      for (const pending of flow.prompts.values()) pending.reject(new Error("The login ended."));
      this.#flows.delete(request.flowId);
    }
  }

  answer(params: unknown): Record<string, never> {
    const { flowId, promptId, value } = (params ?? {}) as { flowId?: unknown; promptId?: unknown; value?: unknown };
    const pending = typeof flowId === "string" && typeof promptId === "string" ? this.#flows.get(flowId)?.prompts.get(promptId) : undefined;
    if (!pending || typeof value !== "string") throw new BridgeError("not_found", "No question is waiting.");
    pending.resolve(value);
    return {};
  }

  cancel(params: unknown): Record<string, never> {
    const flowId = (params as { flowId?: unknown } | undefined)?.flowId;
    if (typeof flowId === "string") this.#flows.get(flowId)?.abort.abort();
    return {};
  }

  /** Every open login stops (the channel closed). */
  close(): void {
    for (const flow of this.#flows.values()) flow.abort.abort();
  }

  #interaction(flowId: string, flow: Flow): AuthInteraction {
    const notify = (event: AuthFlowEvent) => this.#host.notify(flowId, event);
    return {
      signal: flow.abort.signal,
      notify: (event) => {
        const step = flowEvent(event);
        if (step) notify(step);
      },
      prompt: (prompt) =>
        new Promise<string>((resolve, reject) => {
          const promptId = randomUUID();
          const settle = () => {
            flow.prompts.delete(promptId);
            prompt.signal?.removeEventListener("abort", closed);
            flow.abort.signal.removeEventListener("abort", cancelled);
          };
          const closed = () => {
            settle();
            notify({ type: "prompt_closed", promptId });
            reject(new Error("The question was closed."));
          };
          const cancelled = () => {
            settle();
            reject(new Error("The login was cancelled."));
          };
          if (prompt.signal?.aborted || flow.abort.signal.aborted) return reject(new Error("The question was closed."));
          flow.prompts.set(promptId, {
            resolve: (value) => {
              settle();
              resolve(value);
            },
            reject: (error) => {
              settle();
              reject(error);
            },
          });
          prompt.signal?.addEventListener("abort", closed, { once: true });
          flow.abort.signal.addEventListener("abort", cancelled, { once: true });
          notify(promptEvent(promptId, prompt));
        }),
    };
  }
}

function loginRequest(params: unknown): AuthLoginRequest {
  const { flowId, providerId, type } = (params ?? {}) as Partial<Record<keyof AuthLoginRequest, unknown>>;
  if (typeof flowId !== "string" || !flowId || typeof providerId !== "string" || !providerId || (type !== "oauth" && type !== "api_key")) {
    throw new BridgeError("bad_request", "Invalid login request.");
  }
  return { flowId, providerId, type };
}

/** A provider an extension registered in this pi: the login runtime learns it the same way. */
function adoptExtensionProvider(runtime: LoginRuntime, registry: ModelRegistryView, providerId: string): void {
  if (runtime.getProvider(providerId)) return;
  const native = registry.getRegisteredNativeProvider?.(providerId);
  if (native) return runtime.registerNativeProvider(native);
  const config = registry.getRegisteredProviderConfig?.(providerId);
  if (config) runtime.registerProvider(providerId, config);
}

function promptEvent(promptId: string, prompt: AuthPrompt): AuthFlowEvent {
  const kind = prompt.type === "secret" || prompt.type === "select" || prompt.type === "manual_code" ? prompt.type : "text";
  return {
    type: "prompt",
    promptId,
    kind,
    message: text(prompt.message),
    ...(prompt.placeholder ? { placeholder: text(prompt.placeholder) } : {}),
    ...(kind === "select" ? { options: (prompt.options ?? []).slice(0, 50).map((option) => ({ id: text(option.id), label: text(option.label) })) } : {}),
  };
}

/** pi-ai's AuthEvent as the server sees it; an event of a kind this bridge does not know is left out. */
export function flowEvent(event: AuthEvent): AuthFlowEvent | undefined {
  const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined);
  switch (event.type) {
    case "info": {
      const links = Array.isArray(event.links) ? (event.links as { url?: unknown; label?: unknown }[]).filter((link) => typeof link.url === "string") : [];
      return { type: "info", message: text(event.message), ...(links.length ? { links: links.slice(0, 5).map((link) => ({ url: text(link.url), ...(typeof link.label === "string" ? { label: text(link.label) } : {}) })) } : {}) };
    }
    case "auth_url":
      return typeof event.url === "string" ? { type: "auth_url", url: text(event.url), ...(typeof event.instructions === "string" ? { instructions: text(event.instructions) } : {}) } : undefined;
    case "device_code": {
      if (typeof event.userCode !== "string" || typeof event.verificationUri !== "string") return undefined;
      const interval = number(event.intervalSeconds);
      const expires = number(event.expiresInSeconds);
      return { type: "device_code", userCode: text(event.userCode), verificationUri: text(event.verificationUri), ...(interval ? { intervalSeconds: interval } : {}), ...(expires ? { expiresInSeconds: expires } : {}) };
    }
    case "progress":
      return { type: "progress", message: text(event.message) };
    default:
      return undefined;
  }
}
