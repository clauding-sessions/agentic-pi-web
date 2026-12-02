// Settings › Models, the providers one signs in to:
//   GET    /api/auth/providers           the account sign-in and API-key lists, pi's runtime through the bridge
//   POST   /api/auth/api-key/:provider   { apiKey, serverUrl? } pi's API-key login, its questions answered from the form
//   DELETE /api/auth/api-key/:provider   remove a stored API key (409 when the stored credential is a sign-in)
//   GET    /api/auth/login/:provider     SSE: the provider's account sign-in (login.ts)
//   POST   /api/auth/login/:provider     { token, code } answer one of its questions
//   POST   /api/auth/logout/:provider    remove the stored sign-in (409 when it is an API key)
//   POST   /api/provider-usage/query     { providerId } a quota from the provider's official endpoint
// pi's code runs every login and resolves every credential; Pi2Web stores
// and removes auth.json entries under pi's lock, as Pi Web did.
import { z } from "zod";
import type { BridgeLink } from "@pi2web/bridge";
import { readCredentialTypes, removeCredentialIfType, type CredentialType } from "@pi2web/pi-config";
import { fail, readJson, sse, type App, type ServerContext } from "@pi2web/server";
import { LLAMA_CPP_PROVIDER_ID, buildApiKeyProviderList, buildOAuthProviderList, type ProviderListingInput } from "@pi2web/shared/provider-listing";
import { PROVIDER_USAGE_IDS } from "@pi2web/shared/provider-usage-ids";
import { Logins, NO_BRIDGE, loginError } from "./login.ts";
import { queryProviderUsage } from "./provider-usage.ts";

const Provider = z
  .string()
  .min(1)
  .max(200)
  .refine((id) => id !== "__proto__");
const ApiKeyBody = z.object({ apiKey: z.string().max(65_536).default(""), serverUrl: z.string().max(2_048).optional() });
const AnswerBody = z.object({ token: z.string().min(1).max(300), code: z.string().max(65_536) });
const UsageBody = z.object({ providerId: z.enum(PROVIDER_USAGE_IDS) });

export interface AuthRoutesOptions {
  /** The usage query's fetch; tests answer it. */
  fetch?: typeof fetch;
}

function providerParam(value: string | undefined): string {
  const parsed = Provider.safeParse(value);
  if (!parsed.success) fail(400, "Invalid provider");
  return parsed.data;
}

export function authRoutes(app: App, ctx: ServerContext, options: AuthRoutesOptions = {}): void {
  const agentDir = ctx.config.piAgentDir;
  const bridge = async (): Promise<BridgeLink | undefined> => (await ctx.processes.control()).bridge;
  const connected = async (): Promise<BridgeLink> => {
    const link = await bridge().catch(() => undefined);
    if (!link?.open) fail(503, NO_BRIDGE);
    return link;
  };
  /** pi composes the provider again, as after its own login; for a router (llama.cpp) it lists its models. */
  const refreshed = async (link: BridgeLink, provider: string, allowNetwork: boolean) => {
    const offline = allowNetwork && /^(1|true|yes)$/i.test(process.env.PI_OFFLINE ?? "");
    const answer = await link.request("auth_refresh", { provider, allowNetwork: allowNetwork && !offline }, { timeoutMs: allowNetwork ? 60_000 : 15_000 }).catch(() => ({ error: "unreachable" }));
    if (answer.error) ctx.log.warn(`pi could not refresh ${provider} after its credential changed`);
    return offline ? { completed: false, reason: "offline" as const } : answer.error ? { completed: false, reason: "unreachable" as const } : { completed: true };
  };
  const logins = new Logins({ agentDir, bridge, refreshed, log: ctx.log });
  const removed = async (provider: string, type: CredentialType, other: string) => {
    const removal = await removeCredentialIfType(agentDir, provider, type).catch((error: unknown) => fail(500, loginError(error)));
    if (removal.status === "type_mismatch") fail(409, `${provider} is authenticated with ${other}`);
    const link = await bridge().catch(() => undefined);
    if (link?.open) await refreshed(link, provider, false);
  };

  app.get("/api/auth/providers", async (c) => {
    const link = await connected();
    const [{ providers }, types] = await Promise.all([link.request("auth_providers").catch(() => fail(502, "pi did not list its providers.")), readCredentialTypes(agentDir)]);
    const inputs: ProviderListingInput[] = providers.map((p) => ({
      id: p.id,
      name: p.name,
      hasApiKeyLogin: p.apiKeyLogin,
      hasOAuth: Boolean(p.oauth),
      ...(p.oauth?.name ? { oauthName: p.oauth.name } : {}),
      status: p.status,
      ...(types.has(p.id) ? { credentialType: types.get(p.id) } : {}),
      modelCount: p.modelCount,
    }));
    const oauthProviders = buildOAuthProviderList(inputs);
    c.header("Cache-Control", "no-store");
    return c.json({
      providers: oauthProviders,
      oauthProviders,
      apiKeyProviders: buildApiKeyProviderList(inputs),
      // Every provider, not only those with a chat model: the Models sidebar labels them all.
      providerNames: Object.fromEntries(inputs.map((p) => [p.id, p.name])),
    });
  });

  app.post("/api/auth/api-key/:provider", async (c) => {
    const provider = providerParam(c.req.param("provider"));
    const body = await readJson(c, ApiKeyBody);
    const llama = provider === LLAMA_CPP_PROVIDER_ID;
    const apiKey = body.apiKey.trim();
    if (!llama && !apiKey) fail(400, "apiKey is required");
    const routerUrl = llama && body.serverUrl ? URL.parse(body.serverUrl) : null;
    if (llama && (!routerUrl || !["http:", "https:"].includes(routerUrl.protocol))) fail(400, "Enter an http or https llama.cpp router URL");
    let catalog;
    try {
      catalog = await logins.apiKey(provider, { apiKey, ...(routerUrl ? { serverUrl: routerUrl.href } : {}) }, c.req.raw.signal);
    } catch (error) {
      const message = loginError(error);
      fail(message === NO_BRIDGE ? 503 : 400, message);
    }
    return c.json(llama ? { success: true, catalog } : { success: true });
  });

  app.delete("/api/auth/api-key/:provider", async (c) => {
    const provider = providerParam(c.req.param("provider"));
    await removed(provider, "api_key", "an account sign-in, not an API key");
    return c.json({ success: true });
  });

  app.get("/api/auth/login/:provider", (c) => {
    const provider = providerParam(c.req.param("provider"));
    return sse(c, (sink) => logins.start(provider, sink));
  });

  app.post("/api/auth/login/:provider", async (c) => {
    const provider = providerParam(c.req.param("provider"));
    const { token, code } = await readJson(c, AnswerBody);
    if (!token.startsWith(`${provider}-`)) fail(400, "Token does not match provider");
    if (!logins.answer(provider, token, code)) fail(404, "No pending login for token");
    return c.json({ ok: true, provider });
  });

  app.post("/api/auth/logout/:provider", async (c) => {
    const provider = providerParam(c.req.param("provider"));
    await removed(provider, "oauth", "an API key, not an account sign-in");
    return c.json({ ok: true });
  });

  app.post("/api/provider-usage/query", async (c) => {
    const { providerId } = await readJson(c, UsageBody);
    const link = await bridge().catch(() => undefined);
    return c.json(await queryProviderUsage(link, providerId, options.fetch ?? fetch));
  });
}
