// Provider accounts (T6.2, PLAN §8 E30):
//   GET    /api/auth/providers                OAuth and API-key provider lists
//   POST   /api/auth/api-key/:provider        { apiKey, serverUrl? } save (serverUrl: llama.cpp) | DELETE remove
//   POST   /api/auth/logout/:provider         OAuth logout
//   GET    /api/auth/login/:provider          the login's events (SSE) | POST { token, code } the user's answer
//   POST   /api/provider-usage/query          { providerId } usage quotas
import { fail, readJson, sse, type App } from "@pi2web/server";
import { z } from "zod";
import type { ProviderAccounts } from "../services/auth/provider-accounts.ts";
import { ProviderId } from "../models/schemas.ts";

const ApiKeyBody = z.object({ apiKey: z.string().max(4_096), serverUrl: z.string().max(2_048).optional() });
const AnswerBody = z.object({ token: z.string().min(1).max(200), code: z.string().max(8_192) });
const UsageBody = z.object({ providerId: z.string().max(100) });

const providerParam = (value: string | undefined) => {
  const parsed = ProviderId.safeParse(value);
  return parsed.success ? parsed.data : fail(400, "Invalid provider");
};

export function authRoutes(app: App, accounts: ProviderAccounts): void {
  app.get("/api/auth/providers", async (c) => c.json(await accounts.providers()));

  app.post("/api/auth/api-key/:provider", async (c) => {
    const provider = providerParam(c.req.param("provider"));
    const { apiKey, serverUrl } = await readJson(c, ApiKeyBody);
    await accounts.saveApiKey(provider, apiKey, serverUrl);
    return c.json({ success: true });
  });

  app.delete("/api/auth/api-key/:provider", async (c) => {
    await accounts.logout(providerParam(c.req.param("provider")), "oauth");
    return c.json({ success: true });
  });

  app.post("/api/auth/logout/:provider", async (c) => {
    await accounts.logout(providerParam(c.req.param("provider")), "api_key");
    return c.json({ ok: true });
  });

  app.get("/api/auth/login/:provider", (c) => {
    const provider = providerParam(c.req.param("provider"));
    return sse(c, (sink) => {
      const abort = new AbortController();
      void accounts.login(provider, (event) => sink.send(event), abort.signal).then((end) => {
        sink.send(end);
        sink.close();
      });
      return () => abort.abort();
    });
  });

  app.post("/api/auth/login/:provider", async (c) => {
    const provider = providerParam(c.req.param("provider"));
    const { token, code } = await readJson(c, AnswerBody);
    await accounts.answer(provider, token, code);
    return c.json({ ok: true, provider });
  });

  app.post("/api/provider-usage/query", async (c) => c.json(await accounts.usage((await readJson(c, UsageBody)).providerId)));
}
