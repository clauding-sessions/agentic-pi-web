// The engine's session operations (WorkflowHost.sessions, deleteSessions, sessionFiles), built from
// the sessions module's handover. That handover answers `undefined`/false for a session that does
// not exist; here that becomes the engine's `not_found`, which the Pi Session node reports.
import { ServiceError } from "@pi2web/server";
import { ClientError } from "@pi2web/shared/client-error";
import { WorkflowError, type SessionActions } from "@pi2web/workflows";

/** The sessions module's handover (its `SessionOperations`), typed here so the modules stay apart. */
export interface SessionHandover {
  sessionsDir: string;
  isServerSession(sessionId: string): boolean;
  stats(sessionId: string): Promise<Record<string, unknown> | undefined>;
  markdown(sessionId: string, options: { full: boolean }): Promise<{ markdown: string; messageCount: number; omittedMessages: number } | undefined>;
  exportHtml(sessionId: string): Promise<{ html: string; fileName: string } | undefined>;
  rename(sessionId: string, name: string): Promise<boolean>;
  setUiState(sessionId: string, flag: { pinned: boolean } | { archived: boolean }): Promise<boolean>;
  deleteSessions(sessionIds: string[]): Promise<number>;
}

const notFound = () => new WorkflowError("not_found", "Session not found");

function found<T>(value: T | undefined): T {
  if (value === undefined) throw notFound();
  return value;
}

/**
 * The sessions module refuses some operations with a message written for the user (a ServiceError or
 * a ClientError, such as a session whose folder is gone); those reach the node as they are. Any other error stays internal.
 */
async function relay<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ServiceError || error instanceof ClientError) throw new WorkflowError("session_failed", error.message);
    throw error;
  }
}

export function sessionActions(handover: SessionHandover): SessionActions {
  return {
    stats: (sessionId) => relay(async () => found(await handover.stats(sessionId))),
    markdown: (sessionId, options) => relay(async () => found(await handover.markdown(sessionId, options))),
    exportHtml: (sessionId) => relay(async () => found(await handover.exportHtml(sessionId))),
    rename: (sessionId, name) =>
      relay(async () => {
        if (!(await handover.rename(sessionId, name))) throw notFound();
      }),
    setUiState: (sessionId, flag) =>
      relay(async () => {
        if (!(await handover.setUiState(sessionId, flag))) throw notFound();
      }),
  };
}

/** Pruning deletes the sessions of removed executions; a refusal is reported, not thrown past the engine. */
export function relayedDelete(handover: SessionHandover): (sessionIds: string[]) => Promise<number> {
  return (sessionIds) => relay(() => handover.deleteSessions(sessionIds));
}
