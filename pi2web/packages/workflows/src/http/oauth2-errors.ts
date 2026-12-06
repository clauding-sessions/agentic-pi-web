// The error codes RFC 6749 defines for the authorization answer (§4.1.2.1)
// and the token answer (§5.2). The sign-in shows the code when it is one of
// them; anything else a provider sends (other codes, error_description,
// error_uri) may name the client or the code and is never shown (T9.5/9).

const RFC6749_ERRORS: ReadonlySet<string> = new Set([
  "invalid_request",
  "unauthorized_client",
  "access_denied",
  "unsupported_response_type",
  "invalid_scope",
  "server_error",
  "temporarily_unavailable",
  "invalid_client",
  "invalid_grant",
  "unsupported_grant_type",
]);

/** `value` when it is an error code of RFC 6749, else undefined. */
export function oauthErrorCode(value: unknown): string | undefined {
  return typeof value === "string" && RFC6749_ERRORS.has(value) ? value : undefined;
}

/** The `{ oauthError }` a token failure carries in its details, when listed. */
export function oauthErrorDetails(value: unknown): { oauthError: string } | undefined {
  const code = oauthErrorCode(value);
  return code ? { oauthError: code } : undefined;
}
