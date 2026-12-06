// OAuth2 for workflow credentials (11 §3, P7): authorization code (also with PKCE) and
// client credentials, token refresh. Tokens live in the credential's internal field
// `oauthTokenData` (encrypted like every value); the browser part of the flow is the server's
// /workflows/oauth2/* routes.

import { createHash, randomBytes } from "node:crypto";
import { WorkflowError } from "../errors.ts";
import type { CredentialTypeDescription, OAuth2Settings } from "../credentials/types.ts";
import { oauthErrorDetails } from "./oauth2-errors.ts";
import { sendHttpRequest } from "./request.ts";

export interface OAuth2Token {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  /** Epoch ms; absent when the service gave no expires_in. */
  expires_at?: number;
  scope?: string;
}

/** Renew a token this long before it expires. */
const EXPIRY_MARGIN_MS = 60_000;

export function readToken(data: Record<string, unknown>): OAuth2Token | undefined {
  const raw = data.oauthTokenData;
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const token = JSON.parse(raw) as OAuth2Token;
    return typeof token.access_token === "string" && token.access_token ? token : undefined;
  } catch {
    return undefined;
  }
}

export function tokenExpired(token: OAuth2Token, now = Date.now()): boolean {
  return token.expires_at !== undefined && token.expires_at - EXPIRY_MARGIN_MS <= now;
}

/** The endpoints: fixed by a plugin's type, or the generic type's fields. */
export function oauth2Settings(type: CredentialTypeDescription, data: Record<string, unknown>): OAuth2Settings {
  if (type.oauth2) return type.oauth2;
  const grant = data.grantType === "clientCredentials" || data.grantType === "pkce" ? data.grantType : "authorizationCode";
  return {
    authUrl: String(data.authUrl ?? ""),
    accessTokenUrl: String(data.accessTokenUrl ?? ""),
    scope: String(data.scope ?? ""),
    authQueryParameters: String(data.authQueryParameters ?? ""),
    grantType: grant,
  };
}

function tokenFromResponse(body: unknown, previous?: OAuth2Token): OAuth2Token {
  let record = body as Record<string, unknown>;
  // A few services answer form-encoded.
  if (typeof body === "string") record = Object.fromEntries(new URLSearchParams(body));
  if (!record || typeof record.access_token !== "string") {
    const reason = record && typeof record.error === "string" ? `${record.error}${typeof record.error_description === "string" ? `: ${record.error_description}` : ""}` : "no access_token in the answer";
    throw new WorkflowError("oauth2_failed", `The token request failed (${reason})`, { details: oauthErrorDetails(record?.error) });
  }
  const expiresIn = Number(record.expires_in);
  return {
    access_token: record.access_token,
    ...(typeof record.refresh_token === "string" ? { refresh_token: record.refresh_token } : previous?.refresh_token ? { refresh_token: previous.refresh_token } : {}),
    ...(typeof record.token_type === "string" ? { token_type: record.token_type } : {}),
    ...(Number.isFinite(expiresIn) && expiresIn > 0 ? { expires_at: Date.now() + expiresIn * 1000 } : {}),
    ...(typeof record.scope === "string" ? { scope: record.scope } : {}),
  };
}

/** POST to the token endpoint, client credentials as Basic auth (default) or in the body. */
async function tokenRequest(settings: OAuth2Settings, data: Record<string, unknown>, fields: Record<string, string>, signal?: AbortSignal): Promise<unknown> {
  if (!settings.accessTokenUrl) throw new WorkflowError("invalid_parameter", "The credential has no access token URL");
  const clientId = String(data.clientId ?? "");
  const clientSecret = String(data.clientSecret ?? "");
  const inBody = data.authentication === "body" || !clientSecret;
  const form = { ...fields, ...(inBody ? { client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}) } : {}) };
  const response = await sendHttpRequest({
    method: "POST",
    url: settings.accessTokenUrl,
    form,
    headers: {
      Accept: "application/json",
      ...(inBody ? {} : { Authorization: `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64")}` }),
    },
    ignoreHttpStatusErrors: true,
    timeoutMs: 30_000,
  }, signal);
  if (response.statusCode >= 400) {
    const body = response.body as Record<string, unknown> | string;
    const reason = typeof body === "object" && body && typeof body.error === "string" ? `${body.error}${typeof body.error_description === "string" ? `: ${body.error_description}` : ""}` : `HTTP ${response.statusCode}`;
    throw new WorkflowError("oauth2_failed", `The token request failed (${reason})`, { details: oauthErrorDetails(typeof body === "object" && body ? body.error : undefined) });
  }
  return response.body;
}

export async function clientCredentialsToken(settings: OAuth2Settings, data: Record<string, unknown>, signal?: AbortSignal): Promise<OAuth2Token> {
  return tokenFromResponse(await tokenRequest(settings, data, { grant_type: "client_credentials", ...(settings.scope ? { scope: settings.scope } : {}) }, signal));
}

export async function refreshToken(settings: OAuth2Settings, data: Record<string, unknown>, token: OAuth2Token, signal?: AbortSignal): Promise<OAuth2Token> {
  if (!token.refresh_token) throw new WorkflowError("oauth2_reconnect", "The OAuth2 token expired and has no refresh token: connect the credential again");
  return tokenFromResponse(await tokenRequest(settings, data, { grant_type: "refresh_token", refresh_token: token.refresh_token }, signal), token);
}

export async function exchangeCode(settings: OAuth2Settings, data: Record<string, unknown>, code: string, redirectUri: string, codeVerifier?: string): Promise<OAuth2Token> {
  return tokenFromResponse(await tokenRequest(settings, data, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
  }));
}

/** Where the provider sends the browser back (register this URL with the service). */
export function oauthRedirectUri(base: string): string {
  return `${base.replace(/\/+$/, "")}/workflows/oauth2/callback`;
}

// ---- the browser flow: pending authorizations by state (in memory, 10 minutes) ---------------

interface Pending {
  credentialId: string;
  codeVerifier?: string;
  redirectUri: string;
  expiresAt: number;
}

const PENDING_KEY = Symbol.for("pi-web.workflowOAuth2Pending");
const PENDING_TTL_MS = 10 * 60_000;

function pending(): Map<string, Pending> {
  const scope = globalThis as Record<symbol, Map<string, Pending> | undefined>;
  return (scope[PENDING_KEY] ??= new Map());
}

/** The provider's authorization URL for a credential; remembers state and PKCE verifier. */
export function authorizationUrl(settings: OAuth2Settings, data: Record<string, unknown>, credentialId: string, redirectUri: string): string {
  if (!settings.authUrl) throw new WorkflowError("invalid_parameter", "The credential has no authorization URL");
  const now = Date.now();
  for (const [state, entry] of pending()) if (entry.expiresAt < now) pending().delete(state);
  const state = randomBytes(24).toString("base64url");
  const url = new URL(settings.authUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", String(data.clientId ?? ""));
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  if (settings.scope) url.searchParams.set("scope", settings.scope);
  let codeVerifier: string | undefined;
  if (settings.grantType === "pkce") {
    codeVerifier = randomBytes(48).toString("base64url");
    url.searchParams.set("code_challenge", createHash("sha256").update(codeVerifier).digest("base64url"));
    url.searchParams.set("code_challenge_method", "S256");
  }
  for (const [key, value] of new URLSearchParams(settings.authQueryParameters ?? "")) url.searchParams.set(key, value);
  pending().set(state, { credentialId, redirectUri, expiresAt: now + PENDING_TTL_MS, ...(codeVerifier ? { codeVerifier } : {}) });
  return url.toString();
}

/** Takes the pending authorization of `state` (once). */
export function takePending(state: string): Pending | undefined {
  const entry = pending().get(state);
  pending().delete(state);
  return entry && entry.expiresAt >= Date.now() ? entry : undefined;
}
