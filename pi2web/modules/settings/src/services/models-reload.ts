// After models.json, the stored catalogs or a credential changed (T14.3,
// T6.1/2–3): every pi on this machine reads its models again through its
// bridge (`models.reload`, pi's ModelRegistry.refresh), so an open session's
// model selector and next model choice see the change without a restart.
// The control process starts again when its bridge cannot take it. A remote
// PC's pi keeps its own models (T12.4) and is left alone.
import { TO_BRIDGE } from "@pi2web/bridge";
import type { ServerContext } from "@pi2web/server";
import { z } from "zod";

const CONTROL_ID = "control";
const RELOAD_TIMEOUT_MS = 15_000;

/** Every local pi reads models.json and its stored catalogs again; `except` (a process id) is skipped. */
export async function reloadModels(ctx: ServerContext, except?: string): Promise<void> {
  const procs = ctx.processes.all().filter((proc) => !proc.remote && proc.sessionId !== except);
  await Promise.all(
    procs.map(async (proc) => {
      const reloaded = proc.bridge?.connected
        ? await proc.bridge.request(TO_BRIDGE.modelsReload, undefined, z.unknown(), RELOAD_TIMEOUT_MS).then(() => true, () => false)
        : false;
      if (!reloaded && proc.sessionId === CONTROL_ID) await ctx.processes.close(CONTROL_ID);
    }),
  );
}
