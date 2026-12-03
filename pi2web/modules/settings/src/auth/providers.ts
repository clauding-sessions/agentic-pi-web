// What Settings › Models needs to know about pi's providers, asked through the
// bridge of the control process (pi's model registry: names, login methods,
// auth status; T6.2), and saving an API key through `pi auth login --api-key`.
import { fail, type ServerContext } from "@pi2web/server";
import type { AuthProviderInfo } from "@pi2web/bridge";
import type { LoginFlow, LoginFlows, TokenStep } from "./login-flow.ts";
import type { LoginOutcome } from "./login-output.ts";
import type { ProviderListingInput } from "./provider-listing.ts";

/** A provider id as pi names them; never starts with "-", so never an option for pi. */
export const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export const API_KEY_LOGIN_TIMEOUT_MS = 60_000;

export async function authProviderInfos(ctx: ServerContext): Promise<AuthProviderInfo[]> {
  const control = await ctx.processes.control().catch(() => fail(503, "pi is not available"));
  if (!control.bridge?.connected) fail(503, "The provider list needs Pi2Web's bridge extension, which pi did not load");
  const answer = await control.bridge.request("auth_providers", undefined, 10_000).catch(() => fail(503, "pi did not list its providers"));
  return answer.providers;
}

export async function authProviderInfo(ctx: ServerContext, id: string): Promise<AuthProviderInfo> {
  const info = (await authProviderInfos(ctx)).find((provider) => provider.id === id);
  if (!info) fail(404, `Unknown provider: ${id}`);
  return info;
}

/** A provider an extension registers is pi's terminal's to set up: `pi auth`, which loads no extensions, does not know it. */
export function refuseExtensionProvider(info: AuthProviderInfo): void {
  if (info.extension) fail(409, `${info.name} comes from an extension: set it up with /login in pi's terminal`);
}

export const listingInput = (info: AuthProviderInfo): ProviderListingInput => ({
  id: info.id,
  name: info.name,
  hasApiKeyLogin: info.apiKeyLogin,
  hasOAuth: info.oauthName !== undefined,
  ...(info.oauthName ? { oauthName: info.oauthName } : {}),
  status: info.status,
  ...(info.credentialType ? { credentialType: info.credentialType } : {}),
  modelCount: info.modelCount,
});

// pi asks for the method first for some providers (Amazon Bedrock, Google
// Vertex): the key or token one is taken, as Pi Web took `api-key`/`bearer-token`.
const KEY_METHOD = /\b(?:api[ -]?key|bearer token)\b/i;

/** Saves an API key with pi's own login: the key is typed into pi's terminal, never put on a command line. */
export function saveApiKey(flows: LoginFlows, ctx: ServerContext, provider: string, apiKey: string): Promise<LoginOutcome> {
  // Steps come from pi's output, never during start(): `flow` is set by then.
  let keySent = false;
  const refuse = (message: string) => flow?.cancel({ type: "error", message });
  const onStep = (step: TokenStep) => {
    if (step.type === "select") {
      const method = step.options.find((option) => KEY_METHOD.test(option.label));
      if (method && step.token) flow?.answer(step.token, method.id);
      else refuse(`${provider} needs an interactive setup: use pi auth login in a terminal`);
    } else if (step.type === "prompt" && !keySent && step.token) {
      keySent = true;
      flow?.answer(step.token, apiKey);
    } else if (step.type !== "progress") {
      refuse(`${provider} needs more settings than a key: use pi auth login in a terminal`);
    }
  };
  const flow: LoginFlow | undefined = flows.start({ provider, apiKey: true, spawn: (args, options) => ctx.processes.spawnTerminal(args, options), path: process.env.PATH ?? "", timeoutMs: API_KEY_LOGIN_TIMEOUT_MS, onStep });
  if (!flow) fail(429, "Too many logins at once");
  return flow.done;
}
