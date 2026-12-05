// The browser's own sign-in to Pi2Web (token or password), not a provider's.
import { jsonRequest } from "./http";

export interface WebAuthStatus {
  enabled?: boolean;
  mode?: string;
  authenticated?: boolean;
}

/** Null when the server does not say. */
export async function readWebAuth(): Promise<WebAuthStatus | null> {
  const response = await fetch("/api/web-auth", { cache: "no-store" });
  return response.ok ? response.json() as Promise<WebAuthStatus> : null;
}

/** A refused sign-in's status, and for 429 how many seconds to wait (`Retry-After`). */
export type SignInResult = { ok: true } | { ok: false; status: number; retryAfterSeconds: number | null };

export async function signIn(password: string): Promise<SignInResult> {
  const response = await fetch("/api/web-auth", jsonRequest("POST", { password }));
  if (response.ok) return { ok: true };
  const seconds = Number(response.headers.get("retry-after"));
  return { ok: false, status: response.status, retryAfterSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null };
}

export async function signOut(): Promise<void> {
  const response = await fetch("/api/web-auth", { method: "DELETE" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}
