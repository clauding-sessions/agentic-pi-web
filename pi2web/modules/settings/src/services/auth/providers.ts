// Settings › Models' provider lists: what pi's model registry says through the
// bridge of the control process (names, login methods, auth status), and the
// kind of credential auth.json holds per provider. Only `type` is read from
// auth.json; no value leaves this file.
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { TO_BRIDGE } from "@pi2web/bridge";
import { ServiceError, type BridgeLink, type ServerContext } from "@pi2web/server";
import { buildApiKeyProviderList, buildOAuthProviderList, type ProviderCredentialType, type ProviderListingInput } from "@pi2web/shared/provider-listing";
import { z } from "zod";

export const ProviderIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, "Invalid provider");

const ProvidersAnswer = z.object({
  providers: z
    .array(
      z.object({
        id: ProviderIdSchema,
        name: z.string().max(200),
        hasApiKeyLogin: z.boolean(),
        hasOAuth: z.boolean(),
        oauthName: z.string().max(200).optional(),
        status: z.object({ configured: z.boolean(), source: z.string().max(200).optional() }),
        modelCount: z.number().int().nonnegative(),
      }),
    )
    .max(2_000),
});

const MAX_AUTH_JSON_BYTES = 4 * 1024 * 1024;

/** The credential type per provider in pi's auth.json; empty when there is none or it cannot be read (pi reports it then). */
export async function credentialTypes(agentDir: string): Promise<Map<string, ProviderCredentialType>> {
  const types = new Map<string, ProviderCredentialType>();
  const path = join(agentDir, "auth.json");
  try {
    if ((await stat(path)).size > MAX_AUTH_JSON_BYTES) return types;
    const data: unknown = JSON.parse(await readFile(path, "utf8"));
    if (typeof data !== "object" || data === null || Array.isArray(data)) return types;
    for (const [id, entry] of Object.entries(data)) {
      const type = (entry as { type?: unknown } | null)?.type;
      if (type === "api_key" || type === "oauth") types.set(id, type);
    }
  } catch {
    // missing or damaged: the lists fall back to pi's auth status
  }
  return types;
}

/** How long a request waits for a control process that is starting (after a credential change restarted it). */
const CONNECT_WAIT_MS = 10_000;

/** The control process's bridge once connected; undefined when it does not connect in time. */
export async function controlBridge(ctx: ServerContext): Promise<BridgeLink | undefined> {
  const { bridge } = await ctx.processes.control();
  return bridge && (await bridge.waitConnected(CONNECT_WAIT_MS)) ? bridge : undefined;
}

/** pi's providers as listing inputs; 503 when the control process's bridge does not connect. */
export async function providerInputs(ctx: ServerContext): Promise<ProviderListingInput[]> {
  const bridge = await controlBridge(ctx);
  if (!bridge) throw new ServiceError("unavailable", "The provider list is unavailable: pi's bridge is not connected.");
  const [answer, types] = await Promise.all([
    bridge.request(TO_BRIDGE.authProviders, undefined, ProvidersAnswer, 10_000).catch(() => {
      throw new ServiceError("upstream", "pi did not list its providers.");
    }),
    credentialTypes(ctx.config.piAgentDir),
  ]);
  return answer.providers.map((provider) => {
    const type = types.get(provider.id);
    return { ...provider, ...(type ? { credentialType: type } : {}) };
  });
}

/** GET /api/auth/providers in Pi Web's shape. */
export async function providerLists(ctx: ServerContext) {
  const inputs = await providerInputs(ctx);
  const oauthProviders = buildOAuthProviderList(inputs);
  return {
    providers: oauthProviders,
    oauthProviders,
    apiKeyProviders: buildApiKeyProviderList(inputs),
    providerNames: Object.fromEntries(inputs.map((provider) => [provider.id, provider.name])),
  };
}
