// Provider sign-in (Settings › Models): OAuth and device-code logins, stored
// API keys, and the provider lists.
import { jsonRequest, readAnswer, seg } from "./http";

export interface OAuthProvider {
  id: string;
  name: string;
  usesCallbackServer: boolean;
  loggedIn: boolean;
  /** Provider also accepts an API key, so it appears in both picker sections. */
  supportsApiKey?: boolean;
}

export interface ApiKeyProvider {
  id: string;
  displayName: string;
  configured: boolean;
  source?: string;
  /** auth.json holds a key for it that does not resolve (a failing `!command`). */
  unresolved?: true;
  modelCount: number;
  /** Provider also supports OAuth, so it appears in both picker sections. */
  supportsOAuth?: boolean;
}

export interface AuthProviders {
  oauthProviders?: OAuthProvider[];
  apiKeyProviders?: ApiKeyProvider[];
  providerNames?: Record<string, string>;
}

export async function readAuthProviders(): Promise<AuthProviders> {
  return (await fetch("/api/auth/providers")).json() as Promise<AuthProviders>;
}

/** The login's progress as server-sent events (`auth`, `device_code`, `prompt`, `select`, `progress`, `success`, `error`). */
export function openLogin(providerId: string): EventSource {
  return new EventSource(`/api/auth/login/${seg(providerId)}`);
}

/** Answers the login's prompt (`token` names it): a pasted code or redirect address, or a choice. */
export async function answerLogin(providerId: string, token: string, code: string) {
  return readAnswer<object>(await fetch(`/api/auth/login/${seg(providerId)}`, jsonRequest("POST", { token, code })));
}

export async function logout(providerId: string): Promise<void> {
  await fetch(`/api/auth/logout/${seg(providerId)}`, { method: "POST" });
}

/** Stores an API key (llama.cpp: and its server's address); `catalog` says whether its model list was read. */
export async function saveApiKey(providerId: string, body: { apiKey: string; serverUrl?: string }) {
  return readAnswer<{ catalog: { completed: boolean; reason?: string } }>(await fetch(`/api/auth/api-key/${seg(providerId)}`, jsonRequest("POST", body)));
}

export async function removeApiKey(providerId: string) {
  return readAnswer<{ success: boolean }>(await fetch(`/api/auth/api-key/${seg(providerId)}`, { method: "DELETE" }));
}
