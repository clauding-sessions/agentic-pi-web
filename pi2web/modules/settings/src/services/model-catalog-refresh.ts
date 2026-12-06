// The Models panel's "Refresh catalog": pi's remote provider catalogs, fetched
// now in the control process through its bridge (`models.fetch`, pi's
// ModelRegistry.refresh with the network, what `pi update --models` runs),
// all or one provider's. pi stores them; every other pi on this machine then
// reads them again (models-reload.ts), so open sessions see new models at
// once. Only on the user's request, never on another request's path. Two
// presses for the same providers at once share one pass.
import { TO_BRIDGE } from "@pi2web/bridge";
import { getAvailableModels } from "@pi2web/pi-rpc";
import type { ServerContext } from "@pi2web/server";
import { z } from "zod";
import { isOffline } from "../models/offline.ts";
import { controlBridge } from "./auth/providers.ts";
import { reloadModels } from "./models-reload.ts";

export interface CatalogRefreshResult {
  /** pi refreshed every provider it tried. */
  completed: boolean;
  /** The models pi offers changed. */
  changed: boolean;
  /** `offline`: PI_OFFLINE is set; `runtime`: pi could not be reached. */
  reason?: "offline" | "runtime";
  /** Providers whose catalog could not be fetched, with pi's message. */
  errors?: { providerId: string; message: string }[];
}

const RefreshAnswer = z.object({
  aborted: z.boolean(),
  errors: z.array(z.object({ providerId: z.string().max(200), message: z.string().max(300) })).max(500),
});
const TIMEOUT_MS = 60_000;
const passes = new WeakMap<ServerContext, Map<string, Promise<CatalogRefreshResult>>>();

async function signature(ctx: ServerContext): Promise<string> {
  const control = await ctx.processes.control();
  const models = await getAvailableModels(control.client);
  return models.map((m) => `${m.provider}\u0000${m.id}\u0000${m.name ?? ""}`).sort().join("\n");
}

async function refresh(ctx: ServerContext, provider: string | undefined): Promise<CatalogRefreshResult> {
  if (isOffline()) return { completed: false, changed: false, reason: "offline" };
  let before: string;
  let answer: z.infer<typeof RefreshAnswer>;
  try {
    const bridge = await controlBridge(ctx);
    if (!bridge) return { completed: false, changed: false, reason: "runtime" };
    before = await signature(ctx);
    answer = await bridge.request(TO_BRIDGE.modelsFetch, provider ? { providers: [provider] } : {}, RefreshAnswer, TIMEOUT_MS);
  } catch {
    return { completed: false, changed: false, reason: "runtime" };
  }
  // A pass that failed for one provider may have stored another's catalog: the others read it either way.
  await reloadModels(ctx, "control");
  const changed = await signature(ctx).then((after) => after !== before, () => false);
  return { completed: !answer.aborted && answer.errors.length === 0, changed, ...(answer.errors.length ? { errors: answer.errors } : {}) };
}

/** Every provider's catalog, or only `provider`'s. */
export function refreshCatalogs(ctx: ServerContext, provider?: string): Promise<CatalogRefreshResult> {
  let running = passes.get(ctx);
  if (!running) passes.set(ctx, (running = new Map()));
  const key = provider ?? "";
  const open = running.get(key);
  if (open) return open;
  const pass = refresh(ctx, provider).finally(() => running.delete(key));
  running.set(key, pass);
  return pass;
}
