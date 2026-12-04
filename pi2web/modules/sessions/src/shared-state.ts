// The session catalog and the sidebar's UI state, one pair per server: the routes and the
// workflow engine's handover (workflow-host.ts) work on the same instances.
import type { ServerContext } from "@pi2web/server";
import type { SessionCatalog } from "@pi2web/session-files";
import { createCatalog } from "./routes.ts";
import { UiStateStore } from "./ui-state-store.ts";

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
