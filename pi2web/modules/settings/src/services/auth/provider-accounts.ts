// Provider accounts (T6.2, PLAN §8 E30): the provider lists from pi's
// registry through the bridge, logins and API keys through pi's own login
// flows in the control process (login-flows.ts), logouts through
// `pi auth logout`, usage through the bridge. pi stores and removes every
// credential itself; after a change the control process starts again, since
// its model runtime read the credentials at its start, and every open session
// reads its models again (models-reload.ts), so a new provider shows at once.
import { TO_BRIDGE } from "@pi2web/bridge";
import { ServiceError, type ServerContext } from "@pi2web/server";
import { isProviderUsageId } from "@pi2web/shared/provider-usage-ids";
import { z } from "zod";
import { answerLogin, saveApiKey, startAccountLogin } from "./login-flows.ts";
import type { LoginPageEvent } from "@pi2web/shared/login-events";
import { controlBridge, credentialTypes, providerLists } from "./providers.ts";
import { reloadModels } from "../models-reload.ts";
import { normalizeUsage, type ProviderUsageResult } from "./usage-normalize.ts";

const UsageAnswer = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), payload: z.record(z.string(), z.unknown()) }),
  z.object({ status: z.enum(["auth-unavailable", "query-failed"]) }),
]);
const USAGE_MESSAGES = {
  "auth-unavailable": "Connect this provider before querying usage.",
  "query-failed": "The provider usage query failed.",
} as const;

export class ProviderAccounts {
  readonly #ctx: ServerContext;

  constructor(ctx: ServerContext) {
    this.#ctx = ctx;
  }

  /** The OAuth and API-key providers, in Pi Web's shape. */
  providers() {
    return providerLists(this.#ctx);
  }

  /** An API key, or a server address with an optional key (llama.cpp), through the provider's own API-key login. */
  async saveApiKey(provider: string, apiKey: string, serverUrl?: string): Promise<void> {
    if (!apiKey.trim() && !serverUrl?.trim()) throw new ServiceError("invalid", "apiKey is required");
    const result = await saveApiKey(await this.#bridge(), provider, { apiKey: apiKey.trim(), ...(serverUrl?.trim() ? { serverUrl: serverUrl.trim() } : {}) });
    if (!result.ok) throw new ServiceError("invalid", result.message);
    await this.#forgetCredentials();
  }

  /** Removes the provider's credential unless it is of the kind to keep (an API key is not logged out as OAuth, and the other way round). */
  async logout(provider: string, keep: "api_key" | "oauth"): Promise<void> {
    const { config, processes } = this.#ctx;
    const type = (await credentialTypes(config.piAgentDir)).get(provider);
    if (type === keep) {
      throw new ServiceError("conflict", keep === "oauth" ? `${provider} is authenticated with OAuth, not an API key` : `${provider} is authenticated with an API key, not OAuth`);
    }
    if (!type) return;
    const { code, stderr } = await processes.cli(["auth", "logout", provider], { cwd: config.home, timeoutMs: 30_000 });
    if (code !== 0) throw new ServiceError("failed", stderr.trim().split("\n").pop()?.slice(0, 300) || "The credential could not be removed.");
    await this.#forgetCredentials();
  }

  /** An account login: `send` gets its events (a URL to open, a question); resolves with how it ended. */
  async login(provider: string, send: (event: LoginPageEvent) => void, signal: AbortSignal): Promise<LoginPageEvent> {
    try {
      const end = await startAccountLogin(await this.#bridge(), provider, send, signal);
      if (end.type === "success") await this.#forgetCredentials();
      return end;
    } catch (error) {
      return { type: "error", message: error instanceof ServiceError ? error.message : "The login could not start." };
    }
  }

  /** The user's answer to the login's question (a code pasted from the provider's page). */
  answer(provider: string, token: string, code: string): Promise<void> {
    return answerLogin(provider, token, code);
  }

  /** The provider's usage quotas; a provider that is not connected or does not answer says so. */
  async usage(providerId: string): Promise<ProviderUsageResult> {
    if (!isProviderUsageId(providerId)) throw new ServiceError("invalid", "Unsupported provider");
    const bridge = await controlBridge(this.#ctx);
    const answer = bridge ? await bridge.request(TO_BRIDGE.providerUsage, { providerId }, UsageAnswer, 20_000).catch(() => undefined) : undefined;
    if (answer?.status === "ready") {
      try {
        return { providerId, status: "ready" as const, report: normalizeUsage(providerId, answer.payload) };
      } catch {
        // an answer the normalizer cannot read
      }
    }
    const status = answer?.status === "auth-unavailable" ? "auth-unavailable" : "query-failed";
    return { providerId, status, message: USAGE_MESSAGES[status] };
  }

  async #bridge() {
    const bridge = await controlBridge(this.#ctx);
    if (!bridge) throw new ServiceError("unavailable", "pi's bridge is not connected.");
    return bridge;
  }

  async #forgetCredentials() {
    await this.#ctx.processes.close("control");
    await reloadModels(this.#ctx, "control");
  }
}
