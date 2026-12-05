// A request with a credential (11 §3, P7): the built-in types add their header or query
// parameter, a plugin's type its `authenticate()`, OAuth2 types a bearer token that is fetched
// (client credentials) or refreshed when it expired or the service answered 401. The node never
// sees the values; refreshed tokens are saved back into the credential.

import { WorkflowError } from "../errors.ts";
import { isOAuth2Type, type CredentialTypeDescription } from "../credentials/types.ts";
import type { CredentialTypeModule } from "../node-types.ts";
import type { HttpRequestOptions } from "../node-helper-types.ts";
import { clientCredentialsToken, oauth2Settings, readToken, refreshToken, tokenExpired, type OAuth2Token } from "./oauth2.ts";
import { performHttpRequest } from "./request.ts";

export interface CredentialForRequest {
  id: string;
  name: string;
  type: CredentialTypeDescription;
  module?: CredentialTypeModule;
  data: Record<string, unknown>;
}

export interface CredentialRequestDeps {
  /** Saves new values (a refreshed token) into the credential. */
  save(id: string, data: Record<string, unknown>): void;
  /** Registers a value for masking in run data. */
  addSecret(value: string): void;
}

function basic(user: unknown, password: unknown): string {
  return `Basic ${Buffer.from(`${String(user ?? "")}:${String(password ?? "")}`).toString("base64")}`;
}

/** Adds the built-in types' authentication (no OAuth2). */
export function applyBuiltin(type: string, data: Record<string, unknown>, request: HttpRequestOptions): HttpRequestOptions {
  const headers = { ...(request.headers ?? {}) };
  switch (type) {
    case "httpHeaderAuth":
      headers[String(data.name ?? "Authorization")] = String(data.value ?? "");
      return { ...request, headers };
    case "httpBasicAuth":
      headers.Authorization = basic(data.user, data.password);
      return { ...request, headers };
    case "httpBearerAuth":
      headers.Authorization = `Bearer ${String(data.token ?? "")}`;
      return { ...request, headers };
    case "httpQueryAuth":
      return { ...request, qs: { ...(request.qs ?? {}), [String(data.name ?? "api_key")]: String(data.value ?? "") } };
    case "gitToken":
      headers.Authorization = basic(data.user || "x-access-token", data.token);
      return { ...request, headers };
    default:
      throw new WorkflowError("invalid_parameter", `Credential type "${type}" cannot authenticate HTTP requests`);
  }
}

async function oauthToken(credential: CredentialForRequest, deps: CredentialRequestDeps, signal: AbortSignal | undefined, force: boolean): Promise<OAuth2Token> {
  const settings = oauth2Settings(credential.type, credential.data);
  let token = readToken(credential.data);
  if (token && !force && !tokenExpired(token)) return token;
  if (settings.grantType === "clientCredentials") {
    token = await clientCredentialsToken(settings, credential.data, signal);
  } else if (token) {
    token = await refreshToken(settings, credential.data, token, signal);
  } else {
    throw new WorkflowError("oauth2_reconnect", `Credential "${credential.name}" is not connected yet: open it under Workflows › Credentials and connect it`);
  }
  credential.data = { ...credential.data, oauthTokenData: JSON.stringify(token) };
  deps.save(credential.id, credential.data);
  deps.addSecret(token.access_token);
  if (token.refresh_token) deps.addSecret(token.refresh_token);
  return token;
}

async function authorize(credential: CredentialForRequest, request: HttpRequestOptions, deps: CredentialRequestDeps, signal: AbortSignal | undefined, forceToken: boolean): Promise<HttpRequestOptions> {
  let authorized = request;
  if (isOAuth2Type(credential.type)) {
    const token = await oauthToken(credential, deps, signal, forceToken);
    deps.addSecret(token.access_token);
    authorized = { ...request, headers: { ...(request.headers ?? {}), Authorization: `${token.token_type && token.token_type.toLowerCase() !== "bearer" ? token.token_type : "Bearer"} ${token.access_token}` } };
  }
  if (credential.module?.authenticate) {
    // The plugin's own rule; for OAuth2 types it sees the token in data.oauthTokenData.
    return await credential.module.authenticate({ ...credential.data }, authorized);
  }
  if (isOAuth2Type(credential.type)) return authorized;
  if (credential.type.source === "plugin") {
    const base = credential.type.extends?.find((entry) => entry === "headerAuth" || entry === "basicAuth");
    if (base) return applyBuiltin(base === "headerAuth" ? "httpHeaderAuth" : "httpBasicAuth", credential.data, authorized);
    throw new WorkflowError("invalid_parameter", `Credential type "${credential.type.name}" has no authenticate()`);
  }
  return applyBuiltin(credential.type.name, credential.data, authorized);
}

/** Sends the request with the credential; an OAuth2 401 gets one new token and one retry. */
export async function requestWithCredential(options: HttpRequestOptions, credential: CredentialForRequest, deps: CredentialRequestDeps, signal?: AbortSignal): Promise<unknown> {
  const request: HttpRequestOptions = { ...options };
  delete request.credential;
  const first = await authorize(credential, request, deps, signal, false);
  if (!isOAuth2Type(credential.type)) return performHttpRequest(first, signal);
  try {
    return await performHttpRequest(first, signal);
  } catch (error) {
    const status = (error as { httpCode?: number }).httpCode;
    const token = readToken(credential.data);
    if (status !== 401 || (!token?.refresh_token && oauth2Settings(credential.type, credential.data).grantType !== "clientCredentials")) throw error;
    return performHttpRequest(await authorize(credential, request, deps, signal, true), signal);
  }
}

/** Credential › Test (08 §5): the plugin's test, or for OAuth2 a token that can be had. */
export async function testCredential(credential: CredentialForRequest, deps: CredentialRequestDeps): Promise<{ ok: boolean; message: string } | undefined> {
  const test = credential.module?.test;
  try {
    if (typeof test === "function") {
      const result = await test({ ...credential.data }, { httpRequest: (options) => requestWithCredential({ ...options, credential: credential.type.name }, credential, deps) });
      return { ok: result.ok, message: result.message ?? (result.ok ? "The service accepted the credential" : "The service refused the credential") };
    }
    if (test && typeof test === "object") {
      await requestWithCredential({ ...test.request, credential: credential.type.name }, credential, deps);
      return { ok: true, message: "The service accepted the credential" };
    }
    if (isOAuth2Type(credential.type)) {
      await oauthToken(credential, deps, undefined, false);
      return { ok: true, message: "A token is available" };
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "The test failed" };
  }
  return undefined;
}
