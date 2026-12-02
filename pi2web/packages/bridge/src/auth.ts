// Settings › Providers inside pi: the provider list, a provider's own login
// and its resolved auth, all through the extension context's `modelRegistry`
// (pi's public API). pi runs the login code it would run for `/login`; the
// questions go to the server, which asks the browser, and the credential goes
// back to the server, which stores it the way pi does.
import type { BridgePeer } from "./peer.ts";
import { AuthEventSchema, AuthPromptSchema, BRIDGE_METHODS, CredentialSchema, LOGIN_TIMEOUT_MS, SERVER_METHODS, type AuthEvent, type ProviderInfo } from "./protocol.ts";

interface LoginInteraction {
  signal: AbortSignal;
  prompt(prompt: { type: string; message: string; signal?: AbortSignal }): Promise<string>;
  notify(event: { type: string }): void;
}

interface LoginMethod {
  name?: string;
  login?(interaction: LoginInteraction, options?: { getDeviceId?: () => string }): Promise<unknown>;
}

interface ProviderLike {
  id: string;
  name: string;
  baseUrl?: string;
  auth: { apiKey?: LoginMethod; oauth?: LoginMethod };
  getModels?(): readonly { baseUrl?: string }[];
}

interface ModelAuth {
  apiKey?: string;
  headers?: Record<string, string | null>;
  baseUrl?: string;
}

/** The part of pi's `ctx.modelRegistry` this file uses. */
export interface ModelRegistryLike {
  getAll(): readonly { provider: string }[];
  getModelsOfType?(type: "image" | "classifier"): readonly { provider: string }[];
  getRegisteredProviderIds?(): readonly string[];
  getProvider(id: string): ProviderLike | undefined;
  getProviderAuthStatus(id: string): { configured: boolean; source?: string };
  getProviderAuth(id: string): Promise<{ auth: ModelAuth } | undefined>;
  refresh(options?: { providers?: string[]; allowNetwork?: boolean }): Promise<unknown>;
}

const CANCELLED = "Login cancelled";

/** Every provider pi knows: those with models of any type, and those extensions registered. */
export function listProviders(registry: ModelRegistryLike): ProviderInfo[] {
  const ids = new Set<string>();
  const chat = new Map<string, number>();
  for (const model of registry.getAll()) {
    ids.add(model.provider);
    chat.set(model.provider, (chat.get(model.provider) ?? 0) + 1);
  }
  for (const type of ["image", "classifier"] as const) {
    try {
      for (const model of registry.getModelsOfType?.(type) ?? []) ids.add(model.provider);
    } catch {
      // An older pi without the model type.
    }
  }
  for (const id of registry.getRegisteredProviderIds?.() ?? []) ids.add(id);
  const providers: ProviderInfo[] = [];
  for (const id of ids) {
    const provider = registry.getProvider(id);
    if (!provider) continue;
    const status = registry.getProviderAuthStatus(id);
    const oauthName = provider.auth.oauth ? (provider.auth.oauth.name ?? provider.name) : undefined;
    providers.push({
      id,
      name: provider.name,
      ...(oauthName !== undefined ? { oauth: { name: oauthName } } : {}),
      apiKeyLogin: typeof provider.auth.apiKey?.login === "function",
      status: { configured: status.configured, ...(status.source ? { source: status.source } : {}) },
      modelCount: chat.get(id) ?? 0,
    });
  }
  return providers;
}

function defined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** The fields of pi's `AuthEvent` Pi2Web shows; anything else is not sent. */
function authEvent(raw: Record<string, unknown>): AuthEvent | undefined {
  const { type } = raw;
  const candidate =
    type === "auth_url"
      ? defined({ type, url: raw.url, instructions: raw.instructions })
      : type === "device_code"
        ? defined({ type, userCode: raw.userCode, verificationUri: raw.verificationUri, intervalSeconds: raw.intervalSeconds, expiresInSeconds: raw.expiresInSeconds })
        : type === "info" || type === "progress"
          ? { type, message: raw.message }
          : undefined;
  const parsed = AuthEventSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error(CANCELLED));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error(CANCELLED));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Registers the auth methods; `registry()` is the session's at the time of the call. */
export function serveAuth(peer: BridgePeer, registry: () => ModelRegistryLike): void {
  const logins = new Map<string, AbortController>();

  peer.handle("auth_providers", () => ({ providers: listProviders(registry()) }));

  peer.handle("auth_login", async (raw) => {
    const params = SERVER_METHODS.auth_login.params.parse(raw);
    const provider = registry().getProvider(params.provider);
    if (!provider) throw new Error(`Unknown provider: ${params.provider}`);
    const method = params.type === "oauth" ? provider.auth.oauth : provider.auth.apiKey;
    if (typeof method?.login !== "function") throw new Error(`${provider.name} does not support ${params.type === "oauth" ? "signing in" : "API key login"}`);
    if (logins.has(params.loginId)) throw new Error("This login is already running.");
    const abort = new AbortController();
    logins.set(params.loginId, abort);
    const timer = setTimeout(() => abort.abort(), LOGIN_TIMEOUT_MS);
    timer.unref();
    let deviceIdUsed = false;
    const interaction: LoginInteraction = {
      signal: abort.signal,
      notify(event) {
        const shown = authEvent(event as Record<string, unknown>);
        if (shown) peer.emit("auth", { loginId: params.loginId, event: shown });
      },
      async prompt(prompt) {
        const { signal, ...question } = prompt as { signal?: AbortSignal } & Record<string, unknown>;
        const parsed = AuthPromptSchema.safeParse(question);
        if (!parsed.success) throw new Error(`${provider.name} asked something Pi2Web cannot show.`);
        const asked = peer.request("auth_prompt", { loginId: params.loginId, prompt: parsed.data }, 0);
        const answer = await untilAborted(asked, signal ? AbortSignal.any([abort.signal, signal]) : abort.signal);
        return BRIDGE_METHODS.auth_prompt.result.parse(answer).value;
      },
    };
    const options = params.deviceId ? { getDeviceId: () => ((deviceIdUsed = true), params.deviceId as string) } : {};
    try {
      const credential = CredentialSchema.safeParse(await untilAborted(method.login.call(method, interaction, options), abort.signal));
      if (!credential.success) throw new Error(`${provider.name} returned a credential Pi2Web cannot store.`);
      return { credential: credential.data, ...(deviceIdUsed ? { deviceIdUsed } : {}) };
    } catch (error) {
      if (abort.signal.aborted) throw new Error(CANCELLED, { cause: error });
      throw error;
    } finally {
      clearTimeout(timer);
      logins.delete(params.loginId);
    }
  });

  peer.handle("auth_cancel", (raw) => {
    logins.get(SERVER_METHODS.auth_cancel.params.parse(raw).loginId)?.abort();
    return {};
  });

  peer.handle("auth_refresh", async (raw) => {
    const { provider, allowNetwork } = SERVER_METHODS.auth_refresh.params.parse(raw);
    const result = (await registry().refresh({ providers: [provider], allowNetwork })) as { errors?: Map<string, unknown> } | undefined;
    const error = result?.errors instanceof Map ? result.errors.get(provider) : undefined;
    return error instanceof Error && error.message ? { error: error.message.slice(0, 500) } : {};
  });

  peer.handle("provider_auth", async (raw) => {
    const { provider: id } = SERVER_METHODS.provider_auth.params.parse(raw);
    const provider = registry().getProvider(id);
    if (!provider) throw new Error(`Unknown provider: ${id}`);
    // Catalog providers carry their base URL per model rather than on the provider.
    const baseUrl = provider.baseUrl ?? provider.getModels?.()[0]?.baseUrl;
    const resolved = await registry().getProviderAuth(id);
    const auth = resolved?.auth;
    return {
      ...(baseUrl ? { baseUrl } : {}),
      ...(auth ? { auth: defined({ apiKey: auth.apiKey, headers: auth.headers, baseUrl: auth.baseUrl }) } : {}),
    };
  });
}
