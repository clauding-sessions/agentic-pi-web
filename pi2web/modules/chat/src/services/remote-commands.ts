// The composer's commands a remote session answers through its PC instead of
// a local bridge (T12.4/5): its tools and its sandbox reach the session's pi
// on the PC (protocol 1.5, modules/remote session-methods.ts), which keeps the
// PC's rules; the session's own sandbox folders are the PC's to set. Moving to
// another branch would make a session on this side. Undefined: as local.
import { ServiceError, type RemoteSessionHost, type SessionProcess } from "@pi2web/server";
import type { SessionCommand } from "./chat-service.ts";

export function remoteCommand(remote: RemoteSessionHost | undefined, proc: SessionProcess, command: SessionCommand): Promise<unknown> | undefined {
  if (!remote) throw new ServiceError("unavailable", "Remote sessions are not available.");
  const id = proc.sessionId;
  switch (command.type) {
    case "get_tools":
      return remote.tools(id);
    case "set_tools":
      idle(proc, "tools");
      return remote.setTools(id, command.toolNames).then(() => ({ sessionId: id }));
    case "get_sandbox":
      return remote.sandbox(id);
    case "set_sandbox":
      idle(proc, "the sandbox");
      if (command.folders?.length) throw new ServiceError("conflict", "A remote session's folders are set on its PC.");
      return remote.setSandbox(id, { enabled: command.enabled, network: command.network });
    case "navigate_tree":
      throw new ServiceError("conflict", "Not available for a remote session.");
    default:
      return undefined;
  }
}

/** As here: a change during a run is refused, so a command is never half inside the sandbox. */
function idle(proc: SessionProcess, what: string): void {
  if (proc.running || proc.compacting) throw new ServiceError("conflict", `Wait for the current response to finish before changing ${what}.`);
}
