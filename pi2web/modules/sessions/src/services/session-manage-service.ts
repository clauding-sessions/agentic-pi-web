// The sidebar's management of sessions: pins, archive, project order and
// names, read times; rename; delete one or many; and the agent switcher's
// per-session totals.
import { computeSessionStats, computeSessionTotalActiveMs, getSessionSettings, sideOwnEntries, type SessionCatalog } from "@pi2web/session-files";
import { MAX_PROJECT_NAMES, storedProjectName } from "@pi2web/shared/ui-state";
import { ServiceError, type ServerContext } from "@pi2web/server";
import type { z } from "zod";
import type { UiStateRequestSchema } from "../models/ui-state-schema.ts";
import { UiStateLockedError, type UiStateStore } from "../models/ui-state-store.ts";
import { deleteSessions } from "./delete.ts";
import { readLiveSession } from "./live.ts";
import { renameSession } from "./rename.ts";

export class SessionManageService {
  readonly #ctx: ServerContext;
  readonly #catalog: SessionCatalog;
  readonly #store: UiStateStore;

  constructor(ctx: ServerContext, catalog: SessionCatalog, store: UiStateStore) {
    this.#ctx = ctx;
    this.#catalog = catalog;
    this.#store = store;
  }

  uiState() {
    return this.#store.read();
  }

  /** Applies one sidebar change; answers the whole state. */
  async updateUiState(request: z.infer<typeof UiStateRequestSchema>) {
    let state;
    try {
      state = await this.#store.update(request);
    } catch (error) {
      if (error instanceof UiStateLockedError) throw new ServiceError("conflict", "The sidebar state is locked by another process");
      throw error;
    }
    // A name with no room left was not stored: say so, rather than answer with a state that quietly lacks it.
    if (request.action === "rename-project" && request.name !== null && storedProjectName(state, request.projectKey) !== request.name) {
      throw new ServiceError("conflict", `No room for another project name (at most ${MAX_PROJECT_NAMES})`);
    }
    return state;
  }

  async rename(id: string, name: string): Promise<void> {
    if (!(await renameSession(this.#ctx, id, name))) throw new ServiceError("not_found", "Session not found");
    this.#catalog.invalidate();
  }

  async delete(id: string): Promise<void> {
    if (this.#ctx.remote?.ownsSession(id)) throw new ServiceError("conflict", "A remote PC's sessions are deleted on that PC.");
    const { missing } = await deleteSessions(this.#ctx, this.#catalog, this.#store, [id]);
    if (missing.length > 0) throw new ServiceError("not_found", "Session not found");
  }

  /** A project's "Delete all sessions": running ones are kept. */
  deleteMany(ids: string[]) {
    return deleteSessions(this.#ctx, this.#catalog, this.#store, ids, { keepRunning: true });
  }

  /** Each session's tokens, cost, tool calls and active time; read like a session's detail, never starting pi. */
  async stats(ids: string[]): Promise<Record<string, unknown>> {
    const stats: Record<string, unknown> = {};
    for (const id of new Set(ids)) {
      try {
        const session = await readLiveSession(this.#ctx, id);
        if (!session) continue;
        const { entries, leafId } = session.contents;
        const own = sideOwnEntries(entries);
        const totals = computeSessionStats(own);
        stats[id] = {
          tokens: totals.tokens,
          cost: totals.cost,
          toolCalls: totals.toolCalls,
          totalActiveMs: computeSessionTotalActiveMs(own),
          ...getSessionSettings([...entries], leafId),
        };
      } catch {
        // Malformed or concurrently removed: left out.
      }
    }
    return stats;
  }
}
