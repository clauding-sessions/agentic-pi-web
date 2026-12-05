// The session catalog and the sidebar's UI state, one pair per server: the routes and the
// workflow engine's handover (workflow-host.ts) work on the same instances.
import type { ServerContext } from "@pi2web/server";
import { SessionCatalog } from "@pi2web/session-files";
import { UiStateStore } from "../models/ui-state-store.ts";

export interface SessionState {
  catalog: SessionCatalog;
  store: UiStateStore;
}

const states = new WeakMap<ServerContext, SessionState>();

export function sessionState(ctx: ServerContext): SessionState {
  let state = states.get(ctx);
  if (!state) {
    state = { catalog: createCatalog(ctx), store: new UiStateStore(ctx.config.stateDir, ctx.log) };
    states.set(ctx, state);
  }
  return state;
}

/** The shared catalog, told what changes the list: a run that ended (count, first message), a rename, a session that started or stopped. */
function createCatalog(ctx: ServerContext): SessionCatalog {
  const catalog = SessionCatalog.shared(ctx.config);
  ctx.processes.onStart((proc) => {
    catalog.invalidate();
    proc.client.onEvent((event) => {
      if (event.type === "agent_end" || event.type === "session_info_changed") catalog.invalidate();
    });
  });
  ctx.processes.onExit(() => catalog.invalidate());
  return catalog;
}
