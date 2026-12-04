// Settings › Sandbox (T8.1, PLAN §8 E37): the folders a sandboxed session's
// tools may read or write besides the project, answered to every pi's bridge
// when it sets its sandbox up, and each project's choice for new sessions.
// Turning the sandbox on or off per session is the chat module's (set_sandbox).
//   GET /api/sandbox/settings  { settings, home, available: { ok, reason? }, unreadable? }
//   PUT /api/sandbox/settings  { settings } replace them; running sandboxes are set up again with the folders
import { TO_BRIDGE, TO_SERVER, type SandboxGrants } from "@pi2web/bridge";
import { findLauncher } from "@pi2web/sandbox";
import { readJson, type P2wModule, type ProcessManager } from "@pi2web/server";
import { z } from "zod";
import { foldersFor, SandboxSettingsSchema, SandboxStore } from "./store.ts";

const Body = z.object({ settings: SandboxSettingsSchema });
/** Each running sandbox probes again; a slow one does not hold the answer longer. */
const REFRESH_TIMEOUT_MS = 20_000;
const AnyStatus = z.unknown();

export function createSandboxModule(): P2wModule {
  return {
    name: "sandbox",
    routes(app, ctx) {
      const store = new SandboxStore(ctx.config.stateDir);
      ctx.processes.onStart((proc) => {
        // The process's own folder, never one the bridge names.
        proc.bridge?.handle(TO_SERVER.sandboxFolders, async (): Promise<SandboxGrants> => {
          const { settings } = await store.read();
          return { folders: foldersFor(settings, proc.cwd), hidden: [ctx.config.stateDir] };
        });
      });
      const answer = async () => {
        const stored = await store.read();
        return { settings: stored.settings, home: ctx.config.home, available: availability(), ...(stored.unreadable ? { unreadable: true } : {}) };
      };
      app.get("/api/sandbox/settings", async (c) => c.json(await answer()));
      app.put("/api/sandbox/settings", async (c) => {
        const { settings } = await readJson(c, Body);
        await store.write(settings);
        await refreshAll(ctx.processes);
        return c.json(await answer());
      });
    },
  };
}

/** Whether this machine has the sandbox program; whether it starts is known only when a session tries it. */
function availability(): { ok: boolean; reason?: string } {
  if (process.platform !== "linux" && process.platform !== "darwin") return { ok: false, reason: "The sandbox runs on Linux and macOS only." };
  if (findLauncher(process.platform, process.env.PATH)) return { ok: true };
  return { ok: false, reason: process.platform === "darwin" ? "sandbox-exec was not found." : "bubblewrap (bwrap) is not installed." };
}

/** Every connected bridge sets its sandbox up again; one that is off answers at once. */
async function refreshAll(processes: ProcessManager): Promise<void> {
  await Promise.allSettled(
    processes.sessions().map((proc) => (proc.bridge?.connected ? proc.bridge.request(TO_BRIDGE.sandboxRefresh, undefined, AnyStatus, REFRESH_TIMEOUT_MS) : undefined)),
  );
}

export const sandboxModule: P2wModule = createSandboxModule();
