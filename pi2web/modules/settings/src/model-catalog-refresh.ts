// The Models panel's "Refresh catalog": pi's remote provider catalogs, fetched
// now with pi's own command (`pi update --models`), which writes pi's
// `models-store.json`. Only on the user's request, never on another request's
// path. pi's running processes read the store when they start, so the control
// process starts again afterwards; open sessions see new models after /reload.
// Two presses at once share one pass.
import { getAvailableModels } from "@pi2web/pi-rpc";
import type { ServerContext } from "@pi2web/server";

export interface CatalogRefreshResult {
  /** pi refreshed every provider it tried. */
  completed: boolean;
  /** The models pi offers changed. */
  changed: boolean;
  /** `offline`: PI_OFFLINE is set; `runtime`: pi could not be run. */
  reason?: "offline" | "runtime";
}

const TIMEOUT_MS = 60_000;
const passes = new WeakMap<ServerContext, Promise<CatalogRefreshResult>>();

const truthy = (value: string | undefined) => value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";

async function signature(ctx: ServerContext): Promise<string> {
  const control = await ctx.processes.control();
  const models = await getAvailableModels(control.client);
  return models.map((m) => `${m.provider}\u0000${m.id}\u0000${m.name ?? ""}`).sort().join("\n");
}

async function refresh(ctx: ServerContext): Promise<CatalogRefreshResult> {
  if (truthy(process.env.PI_OFFLINE)) return { completed: false, changed: false, reason: "offline" };
  let before: string;
  let code: number;
  try {
    before = await signature(ctx);
    ({ code } = await ctx.processes.cli(["update", "--models"], { cwd: ctx.config.home, timeoutMs: TIMEOUT_MS }));
  } catch {
    return { completed: false, changed: false, reason: "runtime" };
  }
  // A pass that failed for one provider may have stored another's catalog: compare either way.
  await ctx.processes.close("control");
  const changed = await signature(ctx).then((after) => after !== before, () => false);
  return { completed: code === 0, changed };
}

export function refreshCatalogs(ctx: ServerContext): Promise<CatalogRefreshResult> {
  const running = passes.get(ctx);
  if (running) return running;
  const pass = refresh(ctx).finally(() => passes.delete(ctx));
  passes.set(ctx, pass);
  return pass;
}
