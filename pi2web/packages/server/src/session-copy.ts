// A branch of a session copied into a new session by pi's SessionManager in
// the control process's bridge (session.copy, packages/bridge/src/session-copy.ts):
// the sidebar's Fork, a fork from a message, /clone and a side chat all copy
// this way (T14.4). The session that runs on the source goes on as it is.
import { TO_BRIDGE, type SessionCopyAnswer, type SessionCopyRequest } from "@pi2web/bridge";
import { BridgeError } from "@pi2web/bridge/host";
import { isAbsolute } from "node:path";
import { z } from "zod";
import type { ProcessManager } from "./processes.ts";
import { ServiceError } from "./service-error.ts";

const CONNECT_WAIT_MS = 10_000;
const COPY_TIMEOUT_MS = 60_000;

const CopyAnswer = z.object({
  sessionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/),
  file: z.string().max(4_096).refine((file) => isAbsolute(file) && file.endsWith(".jsonl")),
  text: z.string().max(1_000_000).optional(),
});

/** The copy pi wrote; a refusal of pi (no such entry, nothing saved yet) is a conflict with pi's reason. */
export async function copySessionBranch(processes: ProcessManager, request: SessionCopyRequest): Promise<SessionCopyAnswer> {
  const { bridge } = await processes.control();
  if (!bridge || !(await bridge.waitConnected(CONNECT_WAIT_MS))) throw new ServiceError("unavailable", "Copying a session needs pi's bridge, which is not connected.");
  try {
    const answer = await bridge.request(TO_BRIDGE.sessionCopy, request, CopyAnswer, COPY_TIMEOUT_MS);
    return { sessionId: answer.sessionId, file: answer.file, ...(answer.text !== undefined ? { text: answer.text } : {}) };
  } catch (error) {
    if (error instanceof BridgeError && (error.code === "not_found" || error.code === "bad_request")) throw new ServiceError("conflict", error.message.slice(0, 300));
    throw new ServiceError("failed", "pi could not copy the session.");
  }
}
