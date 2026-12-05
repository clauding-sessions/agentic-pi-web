// Settings › Models: the providers pi knows a login or an API key for, and every provider's runtime display name.

import { useCallback, useState } from "react";
import { type ApiKeyProvider, type OAuthProvider, readAuthProviders } from "@/lib/api/auth";

export function useAuthProviders() {
  const [oauthProviders, setOauthProviders] = useState<OAuthProvider[]>([]);
  const [apiKeyProviders, setApiKeyProviders] = useState<ApiKeyProvider[]>([]);
  /** Runtime display names of every provider, including ones with no chat models. */
  const [providerNames, setProviderNames] = useState<Record<string, string>>({});
  /** Set once the provider lists have answered; until then an overrides-only entry may be a managed provider's. */
  const [authListed, setAuthListed] = useState(false);

  /** Resolves true once the lists and runtime names have been replaced. */
  const refreshAuthProviders = useCallback(() => readAuthProviders()
    .then((d) => {
      if (Array.isArray(d.oauthProviders)) setOauthProviders(d.oauthProviders);
      if (Array.isArray(d.apiKeyProviders)) setApiKeyProviders(d.apiKeyProviders);
      setProviderNames(d.providerNames ?? {});
      return true;
    })
    .catch(() => false)
    .finally(() => setAuthListed(true)), []);

  return { oauthProviders, apiKeyProviders, providerNames, authListed, refreshAuthProviders };
}
