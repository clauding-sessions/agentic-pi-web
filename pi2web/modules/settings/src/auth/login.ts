// A provider login as the settings page runs it (GET /api/auth/login/:provider
// streams, POST answers): pi runs the provider's own login code in the
// control process through the bridge. Its questions and progress reach the
// page as Pi Web's events (`auth`, `device_code`, `prompt_request`,
// `select_request`, `progress`, then `success`, `error` or `cancelled`), each
// question with a random token the answer must carry. The credential pi
// returns is stored in auth.json under pi's lock.
import { randomUUID } from "node:crypto";
import { BridgeError, LOGIN_TIMEOUT_MS, type AuthEvent, type AuthPrompt, type BridgeLink } from "@pi2web/bridge";
import { AuthFileError, PiLockError, globalSettingsPath, modifySettingsFile, readSettingsLenient, storeCredential } from "@pi2web/pi-config";
import type { SseSink } from "@pi2web/server";

type AuthType = "oauth" | "api_key";

/** Whether pi could list the provider's models afterwards (Pi Web's `catalog` for a llama.cpp router). */
export interface Catalog {
  completed: boolean;
  reason?: "offline" | "unreachable";
}

interface Pending {
  provider: string;
  loginId: string;
  resolve(value: string): void;
  reject(error: Error): void;
}

interface Flow {
  provider: string;
  loginId: string;
  link: BridgeLink;
  tokens: Set<string>;
  ask(prompt: AuthPrompt): Promise<string>;
  /** The one token a pasted code or redirect URL answers: shared by `auth_url` and a `manual_code` question. */
  manual?: { token: string; value: Promise<string> };
}

export interface LoginDeps {
  agentDir: string;
  /** The control process's bridge, when it is connected. */
  bridge(): Promise<BridgeLink | undefined>;
  /** After a credential changed: pi composes the provider again (and with the network lists a router's models). */
  refreshed(link: BridgeLink, provider: string, allowNetwork: boolean): Promise<Catalog>;
  log: { warn(message: string): void };
}

export const NO_BRIDGE = "Signing in needs Pi2Web's bridge in pi, which is not connected.";
const CANCELLED = "Login cancelled";
const MAX_LOGINS = 4;

/** A message the page may show: pi's (through the bridge, at most 500 characters) or auth.json's, never an internal one. */
export function loginError(error: unknown): string {
  if (error instanceof PiLockError) return "auth.json is in use by another process. Try again.";
  const known = error instanceof BridgeError || error instanceof AuthFileError;
  return known && error.message ? error.message : "The sign-in failed.";
}

export class Logins {
  private readonly flows = new Map<string, Flow>();
  private readonly pending = new Map<string, Pending>();
  private readonly served = new WeakSet<BridgeLink>();
  private readonly deps: LoginDeps;

  constructor(deps: LoginDeps) {
    this.deps = deps;
  }

  /** Answers a question; false when no login waits for this token of this provider. */
  answer(provider: string, token: string, value: string): boolean {
    const pending = this.pending.get(token);
    if (!pending || pending.provider !== provider) return false;
    pending.resolve(value);
    return true;
  }

  /**
   * Runs the provider's login for one page; `sink` gets its events. Another
   * login of the same provider is cancelled first. Returns the cancel.
   */
  start(provider: string, sink: SseSink): () => void {
    const cancelled = new AbortController();
    void this.run(provider, "oauth", cancelled.signal, { sink }).finally(() => sink.close());
    return () => cancelled.abort();
  }

  /** An API-key login: pi's own steps, its questions answered from the form (Pi Web's rule). */
  async apiKey(provider: string, answers: { apiKey: string; serverUrl?: string }, signal: AbortSignal): Promise<Catalog> {
    let keySent = false;
    // A router URL (llama.cpp) means pi lists the models it serves, from the network.
    const allowNetwork = Boolean(answers.serverUrl);
    const outcome = await this.run(provider, "api_key", signal, { allowNetwork, answer: (prompt) => {
      if (answers.serverUrl && prompt.type === "text") return answers.serverUrl;
      if (prompt.type === "select") {
        const option = prompt.options.find((o) => o.id === "api-key" || o.id === "bearer-token");
        if (option) return option.id;
        throw new BridgeError(`${provider} requires interactive authentication setup`);
      }
      if (prompt.type === "secret" && !keySent) {
        keySent = true;
        return answers.apiKey;
      }
      throw new BridgeError(`${provider} requires additional authentication settings`);
    } });
    if (outcome === "cancelled") throw new BridgeError(CANCELLED);
    if ("error" in outcome) throw new BridgeError(outcome.error);
    return outcome.catalog;
  }

  private async run(
    provider: string,
    type: AuthType,
    signal: AbortSignal,
    how: { sink?: SseSink; answer?: (prompt: AuthPrompt) => string; allowNetwork?: boolean },
  ): Promise<{ catalog: Catalog } | "cancelled" | { error: string }> {
    const { sink, answer } = how;
    const fail = (error: string) => {
      sink?.send({ type: "error", message: error });
      return { error };
    };
    const link = await this.deps.bridge().catch(() => undefined);
    if (!link?.open) return fail(NO_BRIDGE);
    for (const flow of this.flows.values()) if (flow.provider === provider) void this.cancel(flow);
    if (this.flows.size >= MAX_LOGINS) return fail("Too many sign-ins at once.");
    this.serve(link);
    const flow: Flow = {
      provider,
      loginId: randomUUID(),
      link,
      tokens: new Set(),
      ask: (prompt) => (answer ? Promise.resolve().then(() => answer(prompt)) : this.ask(flow, prompt, sink)),
    };
    this.flows.set(flow.loginId, flow);
    const stopEvents = link.onEvent((event) => {
      if (event.name === "auth" && event.data.loginId === flow.loginId) this.notify(flow, event.data.event, sink);
    });
    const onAbort = () => void this.cancel(flow);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const deviceId = await this.deviceId();
      const result = await link.request(
        "auth_login",
        { loginId: flow.loginId, provider, type, ...(deviceId ? { deviceId: deviceId.id } : {}) },
        { timeoutMs: LOGIN_TIMEOUT_MS + 60_000 },
      );
      await storeCredential(this.deps.agentDir, provider, result.credential);
      if (result.deviceIdUsed && deviceId?.fresh) await this.keepDeviceId(deviceId.id);
      const catalog = await this.deps.refreshed(link, provider, how.allowNetwork ?? false);
      sink?.send({ type: "success" });
      return { catalog };
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.message === CANCELLED)) {
        sink?.send({ type: "cancelled" });
        return "cancelled";
      }
      if (loginError(error) === "The sign-in failed.") this.deps.log.warn(`sign-in to ${provider} failed: ${error instanceof Error ? error.name : "error"}`);
      return fail(loginError(error));
    } finally {
      signal.removeEventListener("abort", onAbort);
      stopEvents();
      this.finish(flow);
    }
  }

  /** The device id pi's own login passes (`deviceId` in pi's settings), new if pi has none yet. */
  private async deviceId(): Promise<{ id: string; fresh: boolean } | undefined> {
    const settings = await readSettingsLenient(globalSettingsPath(this.deps.agentDir)).catch(() => undefined);
    const existing = settings?.deviceId;
    if (typeof existing === "string" && /^[0-9a-f-]{36}$/i.test(existing)) return { id: existing, fresh: false };
    return { id: randomUUID(), fresh: true };
  }

  private async keepDeviceId(id: string): Promise<void> {
    await modifySettingsFile(globalSettingsPath(this.deps.agentDir), (current) => (current.deviceId ? undefined : { deviceId: id })).catch(() => {
      this.deps.log.warn("the device id could not be saved in pi's settings");
    });
  }

  private serve(link: BridgeLink): void {
    if (this.served.has(link)) return;
    this.served.add(link);
    link.handle("auth_prompt", async ({ loginId, prompt }) => {
      const flow = this.flows.get(loginId);
      if (!flow || flow.link !== link) throw new BridgeError("No such login.");
      return { value: await flow.ask(prompt) };
    });
  }

  private notify(flow: Flow, event: AuthEvent, sink: SseSink | undefined): void {
    if (!sink) return;
    if (event.type === "auth_url") {
      sink.send({ type: "auth", url: event.url, instructions: event.instructions ?? null, token: this.manual(flow).token });
    } else if (event.type === "device_code") {
      sink.send({
        type: "device_code",
        userCode: event.userCode,
        verificationUri: event.verificationUri,
        intervalSeconds: event.intervalSeconds ?? null,
        expiresInSeconds: event.expiresInSeconds ?? null,
      });
    } else {
      sink.send({ type: "progress", message: event.message });
    }
  }

  private ask(flow: Flow, prompt: AuthPrompt, sink: SseSink | undefined): Promise<string> {
    const request = prompt.type === "manual_code" ? this.manual(flow) : this.question(flow);
    if (prompt.type === "select") {
      sink?.send({ type: "select_request", message: prompt.message, options: prompt.options, token: request.token });
    } else {
      sink?.send({ type: "prompt_request", message: prompt.message, placeholder: prompt.placeholder ?? null, token: request.token });
    }
    return request.value;
  }

  private manual(flow: Flow): { token: string; value: Promise<string> } {
    if (!flow.manual) {
      const request = this.question(flow);
      flow.manual = request;
      request.value.then(
        () => (flow.manual = undefined),
        () => (flow.manual = undefined),
      );
    }
    return flow.manual;
  }

  private question(flow: Flow): { token: string; value: Promise<string> } {
    const token = `${flow.provider}-${randomUUID()}`;
    flow.tokens.add(token);
    const value = new Promise<string>((resolve, reject) => {
      const settle = () => {
        flow.tokens.delete(token);
        this.pending.delete(token);
      };
      this.pending.set(token, {
        provider: flow.provider,
        loginId: flow.loginId,
        resolve: (v) => (settle(), resolve(v)),
        reject: (e) => (settle(), reject(e)),
      });
    });
    value.catch(() => {});
    return { token, value };
  }

  private async cancel(flow: Flow): Promise<void> {
    for (const token of [...flow.tokens]) this.pending.get(token)?.reject(new BridgeError(CANCELLED));
    await flow.link.request("auth_cancel", { loginId: flow.loginId }).catch(() => {});
  }

  private finish(flow: Flow): void {
    for (const token of [...flow.tokens]) this.pending.get(token)?.reject(new BridgeError(CANCELLED));
    this.flows.delete(flow.loginId);
  }
}
