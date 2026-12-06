// Provider accounts (T6.2, PLAN §8 E30): the provider lists from pi's
// registry through the bridge, logins and API keys through `pi auth login` in
// a terminal, logouts through `pi auth logout`, usage through the bridge. pi
// stores and removes every credential itself; after a change the control
// process starts again, since its model runtime read the credentials at its
// start.
import { rm } from "node:fs/promises";
import { delimiter } from "node:path";
import { TO_BRIDGE } from "@pi2web/bridge";
import { ServiceError, type ServerContext } from "@pi2web/server";
import { isProviderUsageId } from "@pi2web/shared/provider-usage-ids";
import { z } from "zod";
import { quietBrowserDir } from "../mcp/sign-in.ts";
import { answerLogin, saveApiKey, startAccountLogin, type SpawnTerminal } from "./login-flows.ts";
import type { LoginPageEvent } from "@pi2web/shared/login-events";
import { controlBridge, credentialTypes, providerLists } from "./providers.ts";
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

  async saveApiKey(provider: string, apiKey: string): Promise<void> {
    if (!apiKey.trim()) throw new ServiceError("invalid", "apiKey is required");
    const result = await this.#withTerminal((spawnTerminal) => saveApiKey(provider, apiKey, spawnTerminal));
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
      const end = await this.#withTerminal((spawnTerminal) => startAccountLogin(provider, spawnTerminal, send, signal));
      if (end.type === "success") await this.#forgetCredentials();
      return end;
    } catch (error) {
      return { type: "error", message: error instanceof ServiceError ? error.message : "The login could not start." };
    }
  }

  /** The user's answer to the login's question (a code pasted from the provider's page). */
  answer(provider: string, token: string, code: string): void {
    answerLogin(provider, token, code);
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

  /** pi in a terminal, with a PATH whose `xdg-open`/`open` do nothing: the page opens the sign-in in the user's own browser. */
  async #withTerminal<T>(run: (spawnTerminal: SpawnTerminal) => Promise<T>): Promise<T> {
    const { processes, config } = this.#ctx;
    const noOpen = await quietBrowserDir();
    const path = `${noOpen}${delimiter}${process.env.PATH ?? ""}`;
    try {
      return await run((args) => processes.spawnCli(args, { cwd: config.home, terminal: true, env: { PATH: path, NO_COLOR: "1" } }));
    } finally {
      await rm(noOpen, { recursive: true, force: true });
    }
  }

  #forgetCredentials() {
    return this.#ctx.processes.close("control");
  }
}
