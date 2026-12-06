// The browser sign-in of an OAuth2 credential (authorization code, PKCE):
// where to send the user, and the code taken back, exchanged and kept as the
// credential's token. The state is one-time (http/oauth2.ts).
import type { WorkflowService } from "@pi2web/workflows";
import { WorkflowError } from "@pi2web/workflows";
import { authorizationUrl, exchangeCode, oauth2Settings, oauthRedirectUri, takePending } from "@pi2web/workflows/http/oauth2";
import { oauthErrorCode } from "@pi2web/workflows/http/oauth2-errors";

/** The message with the provider's error code in brackets, when RFC 6749 lists it (T9.5/9). */
const withCode = (message: string, code: unknown) => {
  const listed = oauthErrorCode(code);
  return listed ? `${message} (${listed})` : message;
};

/** How a sign-in step ended; `refused`: the user's to fix, `missing`: no such credential, `failed`: the provider's side. */
export type SignInOutcome =
  | { kind: "redirect"; url: string }
  | { kind: "connected" | "refused" | "missing" | "failed"; message: string; credentialId: string };

export class OAuth2SignIn {
  readonly #service: () => WorkflowService;

  /** `service` throws while the workflow service is unavailable. */
  constructor(service: () => WorkflowService) {
    this.#service = service;
  }

  /** The provider's authorization URL; the provider sends the user back to `adminOrigin`'s callback. */
  start(credentialId: string, adminOrigin: string): SignInOutcome {
    const service = this.#service();
    const refused = (message: string): SignInOutcome => ({ kind: "refused", message, credentialId });
    try {
      const { summary, data } = service.credentials.decrypt(credentialId);
      const type = service.registry.credentialType(summary.type);
      if (!type) return refused("The credential type is not loaded.");
      const settings = oauth2Settings(type, data);
      if (settings.grantType === "clientCredentials") return refused("This credential signs in without a browser: it needs no sign-in.");
      return { kind: "redirect", url: authorizationUrl(settings, data, credentialId, oauthRedirectUri(adminOrigin)) };
    } catch (error) {
      if (error instanceof WorkflowError) return refused(error.message);
      throw error;
    }
  }

  /** The provider's redirect back: the one-time state, then the code for a token. */
  async finish(state: string, code: string | undefined, providerError: string | undefined): Promise<SignInOutcome> {
    // One-time: the state is gone after this call, whatever the provider sent.
    const pending = takePending(state);
    if (!pending) return { kind: "refused", message: "The sign-in expired or was already used. Start it again from the credential.", credentialId: "" };
    const { credentialId } = pending;
    if (!code || providerError) return { kind: "refused", message: withCode("The provider did not grant access.", providerError), credentialId };
    const service = this.#service();
    try {
      const { summary, data } = service.credentials.decrypt(credentialId);
      const type = service.registry.credentialType(summary.type);
      if (!type) return { kind: "refused", message: "The credential type is not loaded.", credentialId };
      const token = await exchangeCode(oauth2Settings(type, data), data, code, pending.redirectUri, pending.codeVerifier);
      service.credentials.update(credentialId, { data: { ...data, oauthTokenData: JSON.stringify(token) } });
      return { kind: "connected", message: `“${summary.name}” is connected.`, credentialId };
    } catch (error) {
      if (error instanceof WorkflowError && error.code === "missing_credential") return { kind: "missing", message: "The credential does not exist any more.", credentialId: "" };
      // The provider's answer may name the client or the code: only a listed error code is shown.
      const details = error instanceof WorkflowError ? (error.details as { oauthError?: string } | undefined) : undefined;
      return { kind: "failed", message: withCode("The provider did not issue a token.", details?.oauthError), credentialId };
    }
  }
}
