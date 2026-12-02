// Provider sign-in for Settings › Models (T6.2), through pi's public extension
// API: `ctx.modelRegistry` lists the providers with their names, login methods
// and status, and runs a provider's own login (OAuth, API key) with structured
// prompts and events, which travel to the server over the channel. pi's API
// does not store what a login returns: the credential goes back to the server,
// which writes pi's auth.json under pi's lock. Provider keys used for a usage
// query stay in pi: the bridge makes that request itself.
import { BridgeError, type Peer, type RequestHandler } from "./peer.ts";

export interface PiAuthStatus {
  configured: boolean;
  source?: string;
  label?: string;
}
type AuthEvent = { type: string } & Record<string, unknown>;
type AuthPrompt = { type: string; message: string; placeholder?: string; options?: readonly { id: string; label: string; description?: string }[]; signal?: AbortSignal };
interface Interaction {
  signal: AbortSignal;
  prompt(prompt: AuthPrompt): Promise<string>;
  notify(event: AuthEvent): void;
}
interface LoginMethod {
  name: string;
  login?(interaction: Interaction, options?: { getDeviceId?: () => string }): Promise<Record<string, unknown>>;
}
export interface PiProvider {
  baseUrl?: string;
  auth: { oauth?: LoginMethod; apiKey?: LoginMethod };
}
/** The parts of pi's ModelRegistry the bridge uses (docs/extensions.md, "ctx.modelRegistry"). */
export interface PiModelRegistry {
  getModelsOfType(type: "chat" | "image" | "classifier", provider?: string): readonly { provider: string; baseUrl?: string }[];
  getRegisteredProviderIds(): readonly string[];
  getProvider(id: string): PiProvider | undefined;
  getProviderDisplayName(id: string): string;
  getProviderAuthStatus(id: string): PiAuthStatus;
  getProviderAuth(id: string): Promise<{ auth: { apiKey?: string; headers?: Record<string, string | null | undefined>; baseUrl?: string } } | undefined>;
}

/** One provider as Settings › Models lists it (Pi Web's ProviderListingInput, without the stored credential type). */
export interface BridgeProvider {
  id: string;
  name: string;
  hasApiKeyLogin: boolean;
  hasOAuth: boolean;
  oauthName?: string;
  status: PiAuthStatus;
  modelCount: number;
}

const TYPES = ["chat", "image", "classifier"] as const;
const USAGE_TIMEOUT_MS = 15_000;
const MAX_USAGE_BYTES = 65_536;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string | undefined => (typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined);

/** Every provider of pi's runtime: those with models of any kind, and those extensions registered. */
export function listProviders(registry: PiModelRegistry): BridgeProvider[] {
  const ids = new Set<string>();
  for (const type of TYPES) for (const model of registry.getModelsOfType(type)) ids.add(model.provider);
  for (const id of registry.getRegisteredProviderIds()) ids.add(id);
  const out: BridgeProvider[] = [];
  for (const id of ids) {
    const provider = registry.getProvider(id);
    if (!provider) continue;
    const { oauth, apiKey } = provider.auth;
    out.push({
      id,
      name: registry.getProviderDisplayName(id),
      hasApiKeyLogin: typeof apiKey?.login === "function",
      hasOAuth: oauth !== undefined,
      ...(oauth?.name ? { oauthName: oauth.name } : {}),
      status: registry.getProviderAuthStatus(id),
      modelCount: registry.getModelsOfType("chat", id).length,
    });
  }
  return out;
}

/** What crosses to the server of a prompt: its kind, texts and choices, never the signal. */
function plainPrompt(prompt: AuthPrompt): Record<string, unknown> {
  const options = prompt.options?.map((o) => ({ id: o.id, label: o.label, ...(o.description ? { description: o.description } : {}) }));
  return { type: prompt.type, message: prompt.message, ...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}), ...(options ? { options } : {}) };
}

/** Asks the server (and through it the user); rejects when the login or this prompt is cancelled. */
async function ask(peer: Peer | undefined, loginId: string, promptId: number, prompt: AuthPrompt, login: AbortSignal): Promise<string> {
  if (!peer || peer.closed) throw new BridgeError("The bridge is not connected.");
  const signal = prompt.signal ? AbortSignal.any([login, prompt.signal]) : login;
  signal.throwIfAborted();
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      peer.notify("auth_prompt_closed", { loginId, promptId });
      reject(new Error("Login cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const answer = await Promise.race([peer.request("auth_prompt", { loginId, promptId, prompt: plainPrompt(prompt) }, { timeoutMs: 0 }), aborted]);
    if (typeof answer !== "string") throw new Error("Login cancelled");
    return answer;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function usage(registry: PiModelRegistry, params: unknown): Promise<unknown> {
  const id = isRecord(params) ? text(params.providerId, 100) : undefined;
  const endpoint = isRecord(params) ? text(params.endpoint, 500) : undefined;
  const minimax = isRecord(params) && params.minimax === true;
  const url = endpoint ? URL.parse(endpoint) : null;
  if (!id || !url || url.protocol !== "https:") throw new BridgeError("query-failed");
  const provider = registry.getProvider(id);
  // Catalog providers such as opencode-go carry their base URL per model.
  const baseUrl = provider?.baseUrl ?? registry.getModelsOfType("chat", id)[0]?.baseUrl;
  const official = (candidate: string | undefined) => URL.parse(candidate ?? "")?.origin === url.origin;
  if (!provider || !official(baseUrl)) throw new BridgeError("query-failed");
  const resolved = await registry.getProviderAuth(id).catch(() => null);
  if (resolved === null) throw new BridgeError("auth-unavailable");
  if (!resolved) throw new BridgeError("auth-missing");
  // A key meant for another origin never goes to the official one.
  if (resolved.auth.baseUrl && !official(resolved.auth.baseUrl)) throw new BridgeError("query-failed");
  const headers = new Headers();
  for (const [name, value] of Object.entries(resolved.auth.headers ?? {})) if (typeof value === "string") headers.set(name, value);
  if (!headers.has("authorization") && resolved.auth.apiKey) headers.set("Authorization", `Bearer ${resolved.auth.apiKey}`);
  if (minimax) {
    const token = /^Bearer\s+(.+)$/i.exec(headers.get("authorization") ?? "")?.[1] ?? resolved.auth.apiKey;
    url.pathname = token?.startsWith("sk-api-") ? "/account/query_balance" : "/v1/token_plan/remains";
  }
  let body: string;
  try {
    const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(USAGE_TIMEOUT_MS) });
    body = await response.text();
    if (!response.ok || body.length > MAX_USAGE_BYTES) throw new Error("bad response");
  } catch {
    throw new BridgeError("query-failed");
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new BridgeError("query-failed");
  }
  if (!isRecord(payload)) throw new BridgeError("query-failed");
  return payload;
}

/** The bridge's auth methods; `registry` and `peer` are read at each call (pi replaces its runtime). */
export function authMethods(registry: () => PiModelRegistry, peer: () => Peer | undefined): Record<string, RequestHandler> {
  const logins = new Map<string, AbortController>();
  let nextPrompt = 1;
  return {
    auth_providers: () => listProviders(registry()),
    auth_login: async (params) => {
      const loginId = isRecord(params) ? text(params.loginId, 100) : undefined;
      const providerId = isRecord(params) ? text(params.providerId, 100) : undefined;
      const type = isRecord(params) ? params.type : undefined;
      const deviceId = isRecord(params) ? text(params.deviceId, 100) : undefined;
      if (!loginId || !providerId || (type !== "oauth" && type !== "api_key") || logins.has(loginId)) throw new BridgeError("Invalid login.");
      const reg = registry();
      const provider = reg.getProvider(providerId);
      const method = type === "oauth" ? provider?.auth.oauth : provider?.auth.apiKey;
      if (!method?.login) throw new BridgeError(`${provider ? reg.getProviderDisplayName(providerId) : providerId} does not support ${type === "oauth" ? "sign-in" : "API key"} login.`);
      const controller = new AbortController();
      logins.set(loginId, controller);
      try {
        const credential = await method.login(
          {
            signal: controller.signal,
            notify: (event) => peer()?.notify("auth_event", { loginId, event }),
            prompt: (prompt) => ask(peer(), loginId, nextPrompt++, prompt, controller.signal),
          },
          deviceId ? { getDeviceId: () => deviceId } : undefined,
        );
        return { credential: { ...credential, type } };
      } catch (error) {
        if (controller.signal.aborted) throw new BridgeError("Login cancelled");
        throw new BridgeError(error instanceof Error && error.message ? error.message.slice(0, 300) : "Login failed.");
      } finally {
        logins.delete(loginId);
      }
    },
    auth_cancel: (params) => {
      const loginId = isRecord(params) ? text(params.loginId, 100) : undefined;
      if (loginId) logins.get(loginId)?.abort();
      return null;
    },
    provider_usage: (params) => usage(registry(), params),
  };
}
