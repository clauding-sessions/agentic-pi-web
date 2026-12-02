// Settings › Models: provider sign-in (T6.2). The provider list and every
// login come from pi through the bridge (provider-auth.ts); credentials are
// stored in and removed from pi's auth.json (packages/pi-config). Paths and
// JSON shapes are Pi Web's.
import { AuthJsonError, PROVIDER_ID, readCredentialTypes, removeCredentialIfType, storeCredential } from "@pi2web/pi-config";
import { BridgeError, fail, readJson, type App, type ServerContext } from "@pi2web/server";
import { LLAMA_CPP_PROVIDER_ID, buildApiKeyProviderList, buildOAuthProviderList, type ProviderListingInput } from "@pi2web/shared/provider-listing";
import { isProviderUsageId } from "@pi2web/shared/provider-usage-ids";
import { z } from "zod";
import { refreshCatalogs } from "./model-catalog-refresh.ts";
import { loginRoutes } from "./auth-login-routes.ts";
import { ProviderAuth, ProviderAuthError, type LoginPrompt } from "./provider-auth.ts";
import { queryProviderUsage } from "./provider-usage.ts";

export function parseProviderId(value: string): string {
  if (!PROVIDER_ID.test(value) || value === "__proto__" || value === "constructor" || value === "prototype") fail(400, "Invalid provider");
  return value;
}

/** Maps a sign-in failure to a short answer; anything else goes to the central handler. */
export function authFailure(error: unknown): never {
  if (error instanceof ProviderAuthError) fail(error.status, error.message);
  if (error instanceof AuthJsonError) fail(409, error.message);
  throw error;
}

/** Answers a key login's prompts the way Pi Web did: the key method, the llama.cpp router URL, the key once. A refusal travels to pi as the login's error. */
function keyAnswers(providerId: string, apiKey: string, routerUrl: string | undefined): (prompt: LoginPrompt) => string {
  let keySent = false;
  return (prompt) => {
    if (routerUrl && prompt.type === "text") return routerUrl;
    if (prompt.type === "select") {
      const option = prompt.options?.find((o) => o.id === "api-key" || o.id === "bearer-token");
      if (option) return option.id;
      throw new BridgeError(`${providerId} requires interactive authentication setup`);
    }
    if (prompt.type === "secret" && !keySent) {
      keySent = true;
      return apiKey;
    }
    throw new BridgeError(`${providerId} requires additional authentication settings`);
  };
}

export function authRoutes(app: App, ctx: ServerContext): void {
  const agentDir = ctx.config.piAgentDir;
  const auth = new ProviderAuth(ctx);
  /** pi's lists change after a login: its control process starts again, unless another login runs on it. */
  const restartControl = async () => {
    if (!auth.busy) await ctx.processes.close("control");
  };
  loginRoutes(app, ctx, auth, restartControl);

  app.get("/api/auth/providers", async (c) => {
    const providers = await auth.providers().catch(authFailure);
    const types = await readCredentialTypes(agentDir);
    const inputs: ProviderListingInput[] = providers.map((p) => ({
      id: p.id,
      name: p.name,
      hasApiKeyLogin: p.hasApiKeyLogin,
      hasOAuth: p.hasOAuth,
      ...(p.oauthName ? { oauthName: p.oauthName } : {}),
      status: { configured: p.status.configured, ...(p.status.source ? { source: p.status.source } : {}) },
      ...(types.has(p.id) ? { credentialType: types.get(p.id) } : {}),
      modelCount: p.modelCount,
    }));
    const oauthProviders = buildOAuthProviderList(inputs);
    const apiKeyProviders = buildApiKeyProviderList(inputs);
    const providerNames = Object.fromEntries(providers.map((p) => [p.id, p.name]));
    return c.json({ providers: oauthProviders, oauthProviders, apiKeyProviders, providerNames });
  });

  app.post("/api/auth/api-key/:provider", async (c) => {
    const providerId = parseProviderId(c.req.param("provider"));
    const body = await readJson(c, z.object({ apiKey: z.string().max(10_000).default(""), serverUrl: z.string().max(2_048).optional() }));
    const llama = providerId === LLAMA_CPP_PROVIDER_ID;
    const apiKey = body.apiKey.trim();
    if (!llama && !apiKey) fail(400, "apiKey is required");
    const routerUrl = llama && body.serverUrl ? URL.parse(body.serverUrl.trim()) : null;
    if (llama && (!routerUrl || !["http:", "https:"].includes(routerUrl.protocol))) fail(400, "Enter an http or https llama.cpp router URL");
    const answer = keyAnswers(providerId, apiKey, routerUrl?.href);
    const abort = new AbortController();
    c.req.raw.signal.addEventListener("abort", () => abort.abort(), { once: true });
    try {
      const credential = await auth.login(
        providerId,
        "api_key",
        { prompt: async (_id, prompt) => answer(prompt), promptClosed: () => {}, event: () => {} },
        abort.signal,
      );
      await storeCredential(agentDir, providerId, credential);
    } catch (error) {
      authFailure(error);
    }
    // llama.cpp's models come from its router: fetch them now, as Pi Web did.
    if (llama) return c.json({ success: true, catalog: await refreshCatalogs(ctx) });
    await restartControl();
    return c.json({ success: true });
  });

  app.delete("/api/auth/api-key/:provider", async (c) => {
    const providerId = parseProviderId(c.req.param("provider"));
    const removal = await removeCredentialIfType(agentDir, providerId, "api_key").catch(authFailure);
    if (removal.status === "type_mismatch") fail(409, `${providerId} is authenticated with OAuth, not an API key`);
    await restartControl();
    return c.json({ success: true });
  });

  app.post("/api/auth/logout/:provider", async (c) => {
    const providerId = parseProviderId(c.req.param("provider"));
    const providers = await auth.providers().catch(authFailure);
    if (!providers.some((p) => p.id === providerId && p.hasOAuth)) fail(400, `Unknown provider: ${providerId}`);
    const removal = await removeCredentialIfType(agentDir, providerId, "oauth").catch(authFailure);
    if (removal.status === "type_mismatch") fail(409, `${providerId} is authenticated with an API key, not OAuth`);
    await restartControl();
    return c.json({ ok: true });
  });

  app.post("/api/provider-usage/query", async (c) => {
    const { providerId } = await readJson(c, z.object({ providerId: z.string().max(100) }));
    if (!isProviderUsageId(providerId)) fail(400, "Unsupported provider");
    return c.json(await queryProviderUsage(ctx, providerId));
  });
}
