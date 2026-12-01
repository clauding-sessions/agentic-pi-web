import { fileErrorAnswer, localFileScope, type FileScope } from "@pi2web/files";
import { fail, type ServerContext } from "@pi2web/server";
import { SessionCatalog } from "@pi2web/session-files";

export function localScope(ctx: ServerContext): FileScope {
  const catalog = SessionCatalog.shared(ctx.config);
  return localFileScope({
    stateDir: ctx.config.stateDir,
    sessions: () => catalog.list({ allowStale: true }),
    runningCwds: () => ctx.processes.sessions().map((p) => p.cwd),
  });
}

/** Runs `work`, turning the files package's refusals into short answers; other errors go to the central handler. */
export async function fileErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const answer = fileErrorAnswer(error);
    if (answer) fail(answer.status, answer.message);
    throw error;
  }
}
