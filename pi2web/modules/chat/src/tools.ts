// The composer's tool presets (T7.4): get_tools and set_tools reach the
// session's bridge (packages/bridge/src/tools.ts), which records the pin in the
// session and applies it to pi's active tools. Chat only cannot be switched to
// while pi runs: such a session starts without tools, extensions, skills and
// MCP (packages/server/src/session-relation.ts), so a change into or out of it
// starts pi again on the same file, as reload does, and the pages reconnect.
import { TO_BRIDGE } from "@pi2web/bridge";
import { BridgeError } from "@pi2web/bridge/channel";
import { fail, type ProcessManager, type SessionProcess } from "@pi2web/server";
import { z } from "zod";

/** A preset's built-ins; the bridge refuses any name that is not one. */
export const ToolNamesSchema = z.array(z.string().regex(/^[a-z]{1,32}$/)).max(16);
export const GetToolsSchema = z.object({ type: z.literal("get_tools") });
export const SetToolsSchema = z.object({ type: z.literal("set_tools"), toolNames: ToolNamesSchema.optional() });

const Done = z.object({});
const ToolList = z.array(z.looseObject({ name: z.string(), description: z.string(), active: z.boolean() }));
const BRIDGE_WAIT_MS = 5_000;

async function bridgeOf(proc: SessionProcess) {
  const bridge = proc.bridge && (await proc.bridge.waitConnected(BRIDGE_WAIT_MS)) ? proc.bridge : undefined;
  if (!bridge) fail(503, "Tool presets need pi's bridge, which is not connected.");
  return bridge;
}

/** The tools pi has for the session, without hidden ones; `active` says which a run gets. */
export async function getTools(proc: SessionProcess): Promise<unknown> {
  return (await bridgeOf(proc)).request(TO_BRIDGE.toolsGet, undefined, ToolList);
}

/** Records and applies a pin (`toolNames`) or clears it (none); a bad name is the client's error. */
export async function pinTools(proc: SessionProcess, toolNames: readonly string[] | undefined): Promise<void> {
  try {
    await (await bridgeOf(proc)).request(TO_BRIDGE.toolsSet, toolNames === undefined ? {} : { toolNames }, Done);
  } catch (error) {
    if (error instanceof BridgeError && error.code === "bad_request") fail(400, error.message);
    throw error;
  }
}

/**
 * set_tools: refused for a side chat or subagent (their tools come from their
 * own entry) and during a run. Answers the session id, and `recreated` when pi
 * was started again for Chat only.
 */
export async function setTools(
  processes: ProcessManager,
  proc: SessionProcess,
  toolNames: readonly string[] | undefined,
  fileExists: (path: string) => Promise<boolean>,
): Promise<{ sessionId: string; recreated?: true }> {
  if (proc.relation === "side" || proc.relation === "subagent") fail(409, "This session's tools are fixed.");
  if (proc.running || proc.compacting) fail(409, "Wait for the current response to finish before changing tools.");
  await pinTools(proc, toolNames);
  const chatOnly = toolNames?.length === 0;
  if (chatOnly === (proc.relation === "chat-only")) return { sessionId: proc.sessionId };
  // pi writes a session's file with its first reply: before that, the new pi gets the pin again.
  const sessionFile = proc.sessionFile && (await fileExists(proc.sessionFile)) ? proc.sessionFile : undefined;
  await processes.close(proc.sessionId);
  const next = await processes.open(
    sessionFile ? { sessionFile, cwd: proc.cwd, sessionId: proc.sessionId } : { cwd: proc.cwd, sessionId: proc.sessionId, chatOnly },
  );
  if (!sessionFile && toolNames !== undefined) await pinTools(next, toolNames);
  return { sessionId: next.sessionId, recreated: true };
}
