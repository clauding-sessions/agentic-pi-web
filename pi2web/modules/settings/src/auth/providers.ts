// Settings › Models' provider list and the usage quota (Pi Web's
// app/api/auth/providers and app/api/provider-usage/query). Pi Web listed
// every provider its ModelRuntime composed; an extension sees pi's model
// registry instead, which lists the providers with models and those
// extensions registered, so the control pi's bridge also gets the ids pi
// offers a login for (its own "Providers:" list, which `pi auth login` prints
// for an id it does not know) and the ids auth.json holds a credential for.
// The credential types come from auth.json, its `type` fields only.
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ServerContext } from "@pi2web/server";
import { readCredentialTypes } from "@pi2web/pi-config";
import { buildApiKeyProviderList, buildOAuthProviderList, type ApiKeyProviderListing, type OAuthProviderListing, type ProviderCredentialType } from "@pi2web/shared/provider-listing";
import { normalizeProviderUsagePayload, providerUsageRequest, type ProviderUsageId, type ProviderUsageResult } from "@pi2web/shared/provider-usage";

export interface AuthProvidersResponse {
  providers: OAuthProviderListing[];
  oauthProviders: OAuthProviderListing[];
  apiKeyProviders: ApiKeyProviderListing[];
  providerNames: Record<string, string>;
}

const LOGIN_IDS_TTL_MS = 5 * 60_000;
const PROVIDER_ID = /^[a-z0-9][\w.-]{0,127}$/i;
let loginIds: { at: number; ids: Promise<string[]> } | undefined;

/** The ids `pi auth login` signs in to; pi prints them for an id it does not know. Kept for a few minutes. */
function piLoginProviderIds(ctx: ServerContext): Promise<string[]> {
  if (loginIds && Date.now() - loginIds.at < LOGIN_IDS_TTL_MS) return loginIds.ids;
  const ids = ctx.processes.cli(["auth", "login", `pi2web-none-${randomUUID()}`], { cwd: ctx.config.home, timeoutMs: 20_000 }).then(
    ({ stderr }) => (/^Providers: (.*)$/m.exec(stderr)?.[1] ?? "").split(", ").filter((id) => PROVIDER_ID.test(id)),
    () => [],
  );
  loginIds = { at: Date.now(), ids };
  void ids.then((list) => {
    if (list.length === 0 && loginIds?.ids === ids) loginIds = undefined;
  });
  return ids;
}

/** The credential types auth.json stores; a damaged file leaves the per-provider status only, as in Pi Web. */
export async function credentialTypes(agentDir: string): Promise<Map<string, ProviderCredentialType>> {
  try {
    return await readCredentialTypes(agentDir);
  } catch {
    return new Map();
  }
}

/**
 * The control pi, started afresh when auth.json changed after it started: pi
 * reads its credentials once, and a login in pi's terminal app (the only one
 * for a provider an extension adds) changes the file behind its back.
 */
async function controlWithCurrentAuth(ctx: ServerContext) {
  const control = await ctx.processes.control();
  const changedAt = await stat(join(ctx.config.piAgentDir, "auth.json")).then((s) => s.mtimeMs, () => 0);
  if (changedAt <= control.startedAt) return control;
  await ctx.processes.close("control");
  return ctx.processes.control();
}

export async function listAuthProviders(ctx: ServerContext): Promise<AuthProvidersResponse | undefined> {
  const [cliIds, types, control] = await Promise.all([piLoginProviderIds(ctx), credentialTypes(ctx.config.piAgentDir), controlWithCurrentAuth(ctx)]);
  if (!control.bridge) return undefined;
  let infos;
  try {
    infos = await control.bridge.authProviders([...new Set([...cliIds, ...types.keys()])]);
  } catch {
    return undefined;
  }
  const inputs = infos.map((info) => {
    const credentialType = types.get(info.id);
    return { ...info, ...(credentialType ? { credentialType } : {}) };
  });
  const oauthProviders = buildOAuthProviderList(inputs);
  return {
    providers: oauthProviders,
    oauthProviders,
    apiKeyProviders: buildApiKeyProviderList(inputs),
    providerNames: Object.fromEntries(inputs.map((provider) => [provider.id, provider.name])),
  };
}

const FAILED = "The provider usage query failed.";

/** The control pi asks the provider with its own credential (bridge/auth.ts); Pi2Web normalizes the answer. */
export async function queryProviderUsage(ctx: ServerContext, providerId: ProviderUsageId): Promise<ProviderUsageResult> {
  let answer;
  try {
    const bridge = (await controlWithCurrentAuth(ctx)).bridge;
    if (!bridge) return { providerId, status: "query-failed", message: FAILED };
    answer = await bridge.providerUsage({ providerId, ...providerUsageRequest(providerId) });
  } catch {
    return { providerId, status: "query-failed", message: FAILED };
  }
  switch (answer.status) {
    case "ready":
      try {
        return { providerId, status: "ready", report: normalizeProviderUsagePayload(providerId, answer.payload) };
      } catch {
        return { providerId, status: "query-failed", message: FAILED };
      }
    case "not-connected":
      return { providerId, status: "auth-unavailable", message: "Connect this provider before querying usage." };
    case "auth-unavailable":
      return { providerId, status: "auth-unavailable", message: "Provider authentication is unavailable." };
    case "query-failed":
      return { providerId, status: "query-failed", message: FAILED };
  }
}

export const isProviderId = (value: string): boolean => PROVIDER_ID.test(value);
