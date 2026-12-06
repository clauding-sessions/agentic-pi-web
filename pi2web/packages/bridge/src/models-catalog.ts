// pi's model catalogs and models.json, read again on the server's word
// (T6.1/2, T6.1/3): a catalog refresh in the control process fetches the
// remote catalogs (all, or one provider's) and pi stores them; every other
// pi then reads models.json and the stored catalogs again, so an open session
// sees the change at its next model choice.
import { BridgeError } from "./channel.ts";
import type { ModelRegistryView } from "./pi-api.ts";
import type { ModelsRefreshAnswer } from "./protocol.ts";

const MAX_IDS = 500;
/** pi's own `pi update --models` gives up after 15 s; a single slow provider should not hold the others' answer longer. */
const FETCH_TIMEOUT_MS = 45_000;

function ids(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_IDS || !value.every((id) => typeof id === "string" && id.length <= 200)) {
    throw new BridgeError("bad_request", "Invalid provider list.");
  }
  return value as string[];
}

/** The remote catalogs fetched now, as pi's `pi update --models` does, for all providers or the named ones. */
export async function fetchCatalogs(registry: ModelRegistryView, params: unknown): Promise<ModelsRefreshAnswer> {
  const providers = ids((params as { providers?: unknown } | undefined)?.providers);
  const result = await registry.refresh({ allowNetwork: true, force: true, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), ...(providers ? { providers } : {}) });
  return { aborted: result.aborted, errors: [...result.errors].map(([providerId, error]) => ({ providerId, message: error.message.slice(0, 300) })) };
}

/** models.json and the stored catalogs read again, without the network. */
export async function reloadModels(registry: ModelRegistryView): Promise<Record<string, never>> {
  await registry.refresh({ allowNetwork: false });
  return {};
}

/** pi's display names of these providers (models.json's `name`, a built-in provider's own). */
export function providerNames(registry: ModelRegistryView, params: unknown): { names: Record<string, string> } {
  const wanted = ids((params as { ids?: unknown } | undefined)?.ids) ?? [];
  const names: Record<string, string> = {};
  for (const id of wanted) {
    const name = registry.getProviderDisplayName(id);
    if (name && name !== id) names[id] = name.slice(0, 200);
  }
  return { names };
}
