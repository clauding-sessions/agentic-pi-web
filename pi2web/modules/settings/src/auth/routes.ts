// /api/auth/* and /api/provider-usage/query (T6.2, PLAN §8 E30): provider
// lists from pi's registry through the bridge, logins and API keys through
// `pi auth login` in a terminal, logouts through `pi auth logout`, usage
// through the bridge. pi stores and removes every credential itself.
import { rm } from "node:fs/promises";
import { delimiter } from "node:path";
import { TO_BRIDGE } from "@pi2web/bridge";
import { fail, readJson, sse, type App, type ServerContext } from "@pi2web/server";
import { isProviderUsageId } from "@pi2web/shared/provider-usage-ids";
import { z } from "zod";
import { quietBrowserDir } from "../mcp/sign-in.ts";
import { LoginError, answerLogin, saveApiKey, startAccountLogin, type SpawnTerminal } from "./login-flows.ts";
import { ProviderIdSchema, controlBridge, credentialTypes, providerLists } from "./providers.ts";
import { normalizeUsage } from "./usage-normalize.ts";

const ApiKeyBody = z.object({ apiKey: z.string().max(4_096), serverUrl: z.string().max(2_048).optional() });
const AnswerBody = z.object({ token: z.string().min(1).max(200), code: z.string().max(8_192) });
const UsageBody = z.object({ providerId: z.string().max(100) });
const UsageAnswer = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), payload: z.record(z.string(), z.unknown()) }),
  z.object({ status: z.enum(["auth-unavailable", "query-failed"]) }),
]);
const USAGE_MESSAGES = {
  "auth-unavailable": "Connect this provider before querying usage.",
  "query-failed": "The provider usage query failed.",
} as const;

const providerParam = (value: string | undefined) => {
  const parsed = ProviderIdSchema.safeParse(value);
  return parsed.success ? parsed.data : fail(400, "Invalid provider");
};

export function authRoutes(app: App, ctx: ServerContext): void {
  /** pi in a terminal, with a PATH whose `xdg-open`/`open` do nothing: the page opens the sign-in in the user's own browser. */
  const withTerminal = async <T>(run: (spawnTerminal: SpawnTerminal) => Promise<T>): Promise<T> => {
    const noOpen = await quietBrowserDir();
    const path = `${noOpen}${delimiter}${process.env.PATH ?? ""}`;
    try {
      return await run((args) => ctx.processes.spawnCli(args, { cwd: ctx.config.home, terminal: true, env: { PATH: path, NO_COLOR: "1" } }));
    } finally {
      await rm(noOpen, { recursive: true, force: true });
    }
  };
  // pi's model runtime in the control process read the credentials at its start.
  const forgetCredentials = () => ctx.processes.close("control");

  const logout = async (provider: string, keep: "api_key" | "oauth") => {
    const type = (await credentialTypes(ctx.config.piAgentDir)).get(provider);
    if (type === keep) {
      fail(409, keep === "oauth" ? `${provider} is authenticated with OAuth, not an API key` : `${provider} is authenticated with an API key, not OAuth`);
    }
    if (!type) return;
    const { code, stderr } = await ctx.processes.cli(["auth", "logout", provider], { cwd: ctx.config.home, timeoutMs: 30_000 });
    if (code !== 0) fail(500, stderr.trim().split("\n").pop()?.slice(0, 300) || "The credential could not be removed.");
    await forgetCredentials();
  };

  app.get("/api/auth/providers", async (c) => c.json(await providerLists(ctx)));

  app.post("/api/auth/api-key/:provider", async (c) => {
    const provider = providerParam(c.req.param("provider"));
    const { apiKey } = await readJson(c, ApiKeyBody);
    if (!apiKey.trim()) fail(400, "apiKey is required");
    const result = await withTerminal((spawnTerminal) => saveApiKey(provider, apiKey, spawnTerminal)).catch((error: unknown) => {
      if (error instanceof LoginError) fail(error.status, error.message);
      throw error;
    });
    if (!result.ok) fail(400, result.message);
    await forgetCredentials();
    return c.json({ success: true });
  });

  app.delete("/api/auth/api-key/:provider", async (c) => {
    await logout(providerParam(c.req.param("provider")), "oauth");
    return c.json({ success: true });
  });

  app.post("/api/auth/logout/:provider", async (c) => {
    await logout(providerParam(c.req.param("provider")), "api_key");
    return c.json({ ok: true });
  });

  app.get("/api/auth/login/:provider", (c) => {
    const provider = providerParam(c.req.param("provider"));
    return sse(c, (sink) => {
      const abort = new AbortController();
      void withTerminal((spawnTerminal) => startAccountLogin(provider, spawnTerminal, (event) => sink.send(event), abort.signal))
        .then(async (end) => {
          if (end.type === "success") await forgetCredentials();
          return end;
        })
        .catch((error: unknown) => ({ type: "error", message: error instanceof LoginError ? error.message : "The login could not start." }))
        .then((end) => {
          sink.send(end);
          sink.close();
        });
      return () => abort.abort();
    });
  });

  app.post("/api/auth/login/:provider", async (c) => {
    const provider = providerParam(c.req.param("provider"));
    const { token, code } = await readJson(c, AnswerBody);
    try {
      answerLogin(provider, token, code);
    } catch (error) {
      if (error instanceof LoginError) fail(error.status, error.message);
      throw error;
    }
    return c.json({ ok: true, provider });
  });

  app.post("/api/provider-usage/query", async (c) => {
    const { providerId } = await readJson(c, UsageBody);
    if (!isProviderUsageId(providerId)) fail(400, "Unsupported provider");
    const bridge = await controlBridge(ctx);
    const answer = bridge
      ? await bridge.request(TO_BRIDGE.providerUsage, { providerId }, UsageAnswer, 20_000).catch(() => undefined)
      : undefined;
    if (answer?.status === "ready") {
      try {
        return c.json({ providerId, status: "ready", report: normalizeUsage(providerId, answer.payload, Date.now()) });
      } catch {
        // an answer the normalizer cannot read
      }
    }
    const status = answer?.status === "auth-unavailable" ? "auth-unavailable" : "query-failed";
    return c.json({ providerId, status, message: USAGE_MESSAGES[status] });
  });
}
