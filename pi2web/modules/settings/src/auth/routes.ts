// Settings › Models' provider sign-in (T6.2, PLAN §8 E30):
//   GET        /api/auth/providers            providers with an account sign-in or an API key, and every provider's name
//   POST       /api/auth/api-key/:provider    { apiKey } saved by `pi auth login --api-key`
//   DELETE     /api/auth/api-key/:provider    the stored API key removed (`pi auth logout`)
//   GET        /api/auth/login/:provider      SSE: `pi auth login` in a pseudo-terminal, step by step
//   POST       /api/auth/login/:provider      { token, code } the answer to the step with that token
//   POST       /api/auth/logout/:provider     the stored account sign-in removed (`pi auth logout`)
//   POST       /api/provider-usage/query      { providerId } the provider's usage, asked by the bridge inside pi
// pi stores and removes credentials itself; Pi2Web never reads auth.json.
// After a change the control process starts again, so lists show it.
import { tmpdir } from "node:os";
import { z } from "zod";
import { fail, readJson, sse, type App, type ServerContext } from "@pi2web/server";
import { isProviderUsageId } from "@pi2web/shared/provider-usage-ids";
import { isTerminalAnswer, LoginFlows, MAX_ANSWER_LENGTH, type TokenStep } from "./login-flow.ts";
import type { LoginOutcome } from "./login-output.ts";
import { authProviderInfo, authProviderInfos, listingInput, PROVIDER_ID, refuseExtensionProvider, saveApiKey } from "./providers.ts";
import { buildApiKeyProviderList, buildOAuthProviderList } from "./provider-listing.ts";
import { normalizeProviderUsagePayload } from "./provider-usage.ts";

export const OAUTH_LOGIN_TIMEOUT_MS = 10 * 60_000;

/** The page's events of Pi Web's login stream. */
function loginEvent(step: TokenStep): Record<string, unknown> {
  switch (step.type) {
    case "auth":
      return { type: "auth", url: step.url, instructions: step.instructions, token: step.token };
    case "device_code":
      return { type: "device_code", userCode: step.userCode, verificationUri: step.verificationUri, intervalSeconds: null, expiresInSeconds: null };
    case "prompt":
      return { type: "prompt_request", message: step.message, placeholder: step.placeholder, token: step.token };
    case "select":
      return { type: "select_request", message: step.message, options: step.options, token: step.token };
    case "progress":
      return { type: "progress", message: step.message };
  }
}

const outcomeEvent = (outcome: LoginOutcome) => (outcome.type === "error" ? { type: "error", message: outcome.message } : { type: outcome.type });

export function authRoutes(app: App, ctx: ServerContext, flows = new LoginFlows()): void {
  const providerId = (raw: string): string => {
    if (!PROVIDER_ID.test(raw)) fail(400, "Invalid provider");
    return raw;
  };
  const changed = () => ctx.processes.close("control");
  const logout = async (id: string): Promise<void> => {
    const result = await ctx.processes.cli(["auth", "logout", id], { cwd: tmpdir(), timeoutMs: 30_000 }).catch(() => fail(500, "pi could not be started"));
    if (result.code !== 0) fail(500, "pi could not remove the credentials");
    await changed();
  };

  app.get("/api/auth/providers", async (c) => {
    const infos = await authProviderInfos(ctx);
    // Providers from extensions are named, but set up in pi's terminal (refuseExtensionProvider).
    const manageable = infos.filter((info) => !info.extension).map(listingInput);
    const oauthProviders = buildOAuthProviderList(manageable);
    const apiKeyProviders = buildApiKeyProviderList(manageable);
    const providerNames = Object.fromEntries(infos.map((info) => [info.id, info.name]));
    return c.json({ providers: oauthProviders, oauthProviders, apiKeyProviders, providerNames });
  });

  app.post("/api/auth/api-key/:provider", async (c) => {
    const id = providerId(c.req.param("provider"));
    const body = await readJson(c, z.object({ apiKey: z.string().max(MAX_ANSWER_LENGTH).optional(), serverUrl: z.string().max(2048).optional() }));
    const apiKey = body.apiKey?.trim() ?? "";
    if (!apiKey) fail(400, "apiKey is required");
    if (!isTerminalAnswer(apiKey)) fail(400, "The key may not contain line breaks or control characters");
    const info = await authProviderInfo(ctx, id);
    refuseExtensionProvider(info);
    if (!info.apiKeyLogin) fail(400, `${info.name} does not support API key login`);
    const outcome = await saveApiKey(flows, ctx, id, apiKey);
    if (outcome.type !== "success") fail(400, outcome.type === "error" ? outcome.message : "The login was cancelled");
    await changed();
    return c.json({ success: true });
  });

  app.delete("/api/auth/api-key/:provider", async (c) => {
    const info = await authProviderInfo(ctx, providerId(c.req.param("provider")));
    refuseExtensionProvider(info);
    if (info.credentialType === "oauth") fail(409, `${info.id} is authenticated with OAuth, not an API key`);
    await logout(info.id);
    return c.json({ success: true });
  });

  app.post("/api/auth/logout/:provider", async (c) => {
    const id = providerId(c.req.param("provider"));
    const info = await authProviderInfo(ctx, id);
    if (info.oauthName === undefined) fail(400, `Unknown provider: ${id}`);
    refuseExtensionProvider(info);
    if (info.credentialType === "api_key") fail(409, `${id} is authenticated with an API key, not OAuth`);
    await logout(id);
    return c.json({ ok: true });
  });

  app.get("/api/auth/login/:provider", async (c) => {
    const id = providerId(c.req.param("provider"));
    const info = await authProviderInfo(ctx, id).catch(() => undefined);
    const refusal = !info || info.oauthName === undefined ? `Unknown provider: ${id}` : info.extension ? `${info.name} comes from an extension: sign in with /login in pi's terminal` : undefined;
    c.header("Cache-Control", "no-store");
    return sse(c, (sink) => {
      if (refusal) {
        sink.send({ type: "error", message: refusal });
        sink.close();
        return undefined;
      }
      const flow = flows.start({
        provider: id,
        apiKey: false,
        spawn: (args, options) => ctx.processes.spawnTerminal(args, options),
        path: process.env.PATH ?? "",
        timeoutMs: OAUTH_LOGIN_TIMEOUT_MS,
        onStep: (step) => sink.send(loginEvent(step)),
      });
      if (!flow) {
        sink.send({ type: "error", message: "Too many logins at once" });
        sink.close();
        return undefined;
      }
      void flow.done.then(async (outcome) => {
        if (outcome.type === "success") await changed().catch(() => {});
        sink.send(outcomeEvent(outcome));
        sink.close();
      });
      // The page left: Esc in pi's /login.
      return () => flow.cancel();
    });
  });

  app.post("/api/auth/login/:provider", async (c) => {
    const id = providerId(c.req.param("provider"));
    const body = await readJson(c, z.object({ token: z.string().min(1).max(200), code: z.string().max(MAX_ANSWER_LENGTH) }));
    const flow = flows.byToken(body.token);
    if (!flow) fail(404, "No pending login for token");
    if (!body.token.startsWith(`${id}-`) || flow.provider !== id) fail(400, "Token does not match provider");
    if (!isTerminalAnswer(body.code)) fail(400, "The answer may not contain line breaks or control characters");
    if (!flow.answer(body.token, body.code)) fail(404, "No pending login for token");
    return c.json({ ok: true, provider: id });
  });

  app.post("/api/provider-usage/query", async (c) => {
    const { providerId: usageId } = await readJson(c, z.object({ providerId: z.string().max(100) }));
    if (!isProviderUsageId(usageId)) fail(400, "Unsupported provider");
    const failed = { providerId: usageId, status: "query-failed", message: "The provider usage query failed." } as const;
    const control = await ctx.processes.control().catch(() => undefined);
    const answer = await control?.bridge?.request("provider_usage", { providerId: usageId }, 20_000).catch(() => undefined);
    if (!answer) return c.json(failed);
    if (answer.status === "auth-unavailable") return c.json({ providerId: usageId, status: "auth-unavailable", message: "Connect this provider before querying usage." });
    if (answer.status !== "ready") return c.json(failed);
    try {
      return c.json({ providerId: usageId, status: "ready", report: normalizeProviderUsagePayload(usageId, answer.payload, Date.now()) });
    } catch {
      return c.json(failed);
    }
  });
}
