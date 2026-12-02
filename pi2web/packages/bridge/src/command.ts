// What only an extension command may do (pi hands `navigateTree` and other
// session controls to command handlers alone): the bridge registers one
// hidden command. The server invokes it as an RPC `prompt` naming a one-time
// nonce, never the work itself; the handler fetches the job for that nonce
// over the channel, runs it with the command's context and reports the
// result. A nonce the server did not issue gets no job, so typing the command
// does nothing.
import { BridgeError, type Peer } from "./peer.ts";

export const BRIDGE_COMMAND = "p2w-bridge";

/** The parts of pi's ExtensionCommandContext the jobs use (docs/extensions.md). */
export interface PiCommandContext {
  navigateTree(targetId: string, options?: { summarize?: boolean; customInstructions?: string; label?: string }): Promise<{ cancelled: boolean }>;
}

export interface PiCommandInfo {
  name: string;
  source: string;
  sourceInfo?: { path?: string };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const ENTRY_ID = /^[\w-]{1,128}$/;

/** The name pi invokes the bridge's command by: pi adds `:1`, `:2` when another extension took the same name. */
export function ownCommandName(commands: readonly PiCommandInfo[], extensionPath: string): string | undefined {
  const own = commands.find(
    (c) => c.source === "extension" && (c.name === BRIDGE_COMMAND || c.name.startsWith(`${BRIDGE_COMMAND}:`)) && c.sourceInfo?.path === extensionPath,
  );
  return own?.name;
}

async function run(job: unknown, ctx: PiCommandContext): Promise<unknown> {
  if (!isRecord(job) || !isRecord(job.params)) throw new BridgeError("Invalid job.");
  if (job.op === "navigate_tree") {
    const { targetId, summarize } = job.params;
    if (typeof targetId !== "string" || !ENTRY_ID.test(targetId)) throw new BridgeError("Invalid entry.");
    const result = await ctx.navigateTree(targetId, { summarize: summarize === true });
    return { cancelled: result.cancelled === true };
  }
  throw new BridgeError("Unknown job.");
}

/** The hidden command's handler. */
export async function runCommand(args: string, ctx: PiCommandContext, peer: Peer | undefined): Promise<void> {
  const nonce = args.trim();
  if (!peer || peer.closed || !/^[\w-]{16,128}$/.test(nonce)) return;
  let job: unknown;
  try {
    job = await peer.request("command_job", { nonce });
  } catch {
    return;
  }
  try {
    peer.notify("command_done", { nonce, result: await run(job, ctx) });
  } catch (error) {
    // pi's own refusal ("Cannot navigate while …", an unknown entry) is meant for the user.
    const message = error instanceof Error && error.message ? error.message.slice(0, 300) : "failed";
    peer.notify("command_done", { nonce, error: message });
  }
}
