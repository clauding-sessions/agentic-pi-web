// Provider sign-in (Pi Web's app/api/auth and app/api/provider-usage; PLAN §8 E30):
//   GET    /api/auth/providers            the OAuth and API key lists (providers.ts)
//   GET    /api/auth/login/:provider      SSE: `pi auth login <provider>` (login-flow.ts)
//   POST   /api/auth/login/:provider      { token, code } the answer to pi's question
//   POST   /api/auth/api-key/:provider    { apiKey, serverUrl? } `pi auth login --api-key` (api-key-login.ts)
//   DELETE /api/auth/api-key/:provider    `pi auth logout`, when the stored credential is an API key
//   POST   /api/auth/logout/:provider     `pi auth logout`, when it is an account sign-in
//   POST   /api/provider-usage/query      { providerId } the quota, asked by the control pi
// pi stores and removes credentials itself; after a change the control pi
// starts afresh, as after any other settings change.
import type { Context } from "hono";
import { z } from "zod";
import { jsonError, readJson, sse, type App, type ServerContext } from "@pi2web/server";
import { LLAMA_CPP_PROVIDER_ID, type ProviderCredentialType } from "@pi2web/shared/provider-listing";
import { isProviderUsageId } from "@pi2web/shared/provider-usage";
import { loginWithApiKey } from "./api-key-login.ts";
import { answerLogin, LoginFlow, type LoginStreamEvent } from "./login-flow.ts";
import { credentialTypes, isProviderId, listAuthProviders, queryProviderUsage } from "./providers.ts";

const OAUTH_TIMEOUT_MS = 10 * 60_000;
const API_KEY_TIMEOUT_MS = 60_000;
const LOGOUT_TIMEOUT_MS = 20_000;

const AnswerBody = z.object({ token: z.string().min(1).max(200), code: z.string().max(8192) });
const ApiKeyBody = z.object({ apiKey: z.string().max(8192).default(""), serverUrl: z.string().max(2048).optional() });
const UsageBody = z.object({ providerId: z.string().max(200) });

const ENDS: LoginStreamEvent["type"][] = ["success", "error", "cancelled"];

export function authRoutes(app: App, ctx: ServerContext): void {
  const { piAgentDir: agentDir, home } = ctx.config;
  const spawn = (args: readonly string[], options: { cwd: string; env: Record<string, string> }) => ctx.processes.spawnCliInTerminal(args, options);
  // Answered after pi exited and the control pi stopped, so the page's refresh lists the new state.
  const restartControl = async (saved: boolean): Promise<void> => {
    if (saved) await ctx.processes.close("control").catch(() => {});
  };
  const providerParam = (c: Context): string | undefined => {
    const provider = c.req.param("provider") ?? "";
    return isProviderId(provider) ? provider : undefined;
  };

  app.get("/api/auth/providers", async (c) => {
    const providers = await listAuthProviders(ctx);
    return providers ? c.json(providers) : jsonError(c, 503, "pi did not list its providers.");
  });

  app.get("/api/auth/login/:provider", (c) => {
    const provider = providerParam(c);
    if (!provider) return jsonError(c, 400, "Unknown provider");
    return sse(c, (sink) => {
      let flow: LoginFlow | undefined;
      let left = false;
      void LoginFlow.begin({
        provider,
        apiKey: false,
        spawn,
        path: process.env.PATH ?? "",
        timeoutMs: OAUTH_TIMEOUT_MS,
        onEvent(event) {
          sink.send(event);
          if (ENDS.includes(event.type)) sink.close();
        },
        onExit: restartControl,
      }).then((started) => {
        flow = started;
        if (left) started.cancel();
      });
      return () => {
        left = true;
        flow?.cancel();
      };
    });
  });

  app.post("/api/auth/login/:provider", async (c) => {
    const provider = providerParam(c);
    const { token, code } = await readJson(c, AnswerBody);
    const result = provider ? answerLogin(provider, token, code) : "unknown";
    if (result === "unknown") return jsonError(c, 404, "No pending login for token");
    if (result === "invalid") return jsonError(c, 400, "The answer must be one line of text.");
    return c.json({ ok: true, provider });
  });

  app.post("/api/auth/api-key/:provider", async (c) => {
    const provider = providerParam(c);
    if (!provider) return jsonError(c, 400, "Unknown provider");
    const { apiKey, serverUrl } = await readJson(c, ApiKeyBody);
    const llama = provider === LLAMA_CPP_PROVIDER_ID;
    if (!llama && !apiKey.trim()) return jsonError(c, 400, "apiKey is required");
    const routerUrl = llama && serverUrl !== undefined ? URL.parse(serverUrl.trim()) : null;
    if (llama && (!routerUrl || !["http:", "https:"].includes(routerUrl.protocol))) return jsonError(c, 400, "Enter an http or https llama.cpp router URL");
    const result = await loginWithApiKey({
      provider,
      apiKey: apiKey.trim(),
      ...(routerUrl ? { serverUrl: routerUrl.href } : {}),
      spawn,
      path: process.env.PATH ?? "",
      timeoutMs: API_KEY_TIMEOUT_MS,
      onExit: restartControl,
    });
    return result.ok ? c.json({ success: true }) : jsonError(c, 400, result.message);
  });

  /** `pi auth logout`, refused when the stored credential is of the other kind (Pi Web's removeStoredCredentialIfType). */
  const logout = async (c: Context, expected: ProviderCredentialType): Promise<Response> => {
    const provider = providerParam(c);
    if (!provider) return jsonError(c, 400, "Unknown provider");
    const stored = (await credentialTypes(agentDir)).get(provider);
    if (stored && stored !== expected) {
      return jsonError(c, 409, expected === "api_key" ? `${provider} is authenticated with OAuth, not an API key` : `${provider} is authenticated with an API key, not OAuth`);
    }
    if (stored) {
      const { code } = await ctx.processes.cli(["auth", "logout", provider], { cwd: home, timeoutMs: LOGOUT_TIMEOUT_MS });
      if (code !== 0) return jsonError(c, 500, "pi could not remove the credential.");
      await restartControl(true);
    }
    return c.json(expected === "api_key" ? { success: true } : { ok: true });
  };
  app.delete("/api/auth/api-key/:provider", (c) => logout(c, "api_key"));
  app.post("/api/auth/logout/:provider", (c) => logout(c, "oauth"));

  app.post("/api/provider-usage/query", async (c) => {
    const { providerId } = await readJson(c, UsageBody);
    if (!isProviderUsageId(providerId)) return jsonError(c, 400, "Unsupported provider");
    return c.json(await queryProviderUsage(ctx, providerId));
  });
}
