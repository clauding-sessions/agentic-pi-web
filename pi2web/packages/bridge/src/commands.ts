// Session actions pi gives only to commands (ExtensionCommandContext), run
// for the server through the bridge's one command (PLAN §8 E31). The server
// prepares an action over the channel and gets a token, sends the prompt
// `/pi2web-bridge <token>` over RPC, and asks for the outcome once pi has
// answered it; pi answers a command's prompt only after its handler returned.
// A token is random, used once and short-lived, so the command typed by hand
// does nothing.
import { randomBytes } from "node:crypto";
import { BridgeError } from "./channel.ts";
import type { ExtensionCommandContext } from "./pi-api.ts";
import { BRIDGE_COMMAND, COMMAND_TOKEN_PATTERN, COMMAND_TOKEN_TTL_MS, type BridgeAction, type CommandOutcome } from "./protocol.ts";

const MAX_PREPARED = 16;
const ENTRY_ID = /^[\w-]{1,128}$/;

export class CommandRunner {
  private readonly prepared = new Map<string, BridgeAction>();
  private readonly outcomes = new Map<string, CommandOutcome>();
  private readonly commandNames: () => readonly { name: string }[];
  private readonly ttlMs: number;

  /** `commandNames`: pi's command list (pi.getCommands()). */
  constructor(commandNames: () => readonly { name: string }[], ttlMs = COMMAND_TOKEN_TTL_MS) {
    this.commandNames = commandNames;
    this.ttlMs = ttlMs;
  }

  /** `command.prepare`: checks the action and holds it under a new token. */
  prepare(params: unknown): { token: string } {
    const action = parseAction(params);
    // pi renames commands whose names clash ("pi2web-bridge:1"); the prompt would then reach the model as text.
    if (!this.commandNames().some((command) => command.name === BRIDGE_COMMAND)) {
      throw new BridgeError("unavailable", "Another extension uses the bridge's command name.");
    }
    if (this.prepared.size >= MAX_PREPARED) throw new BridgeError("busy", "Too many session actions are waiting.");
    const token = randomBytes(16).toString("hex");
    this.prepared.set(token, action);
    this.expire(() => this.prepared.delete(token));
    return { token };
  }

  /** The command's handler: runs the action of a prepared token once; any other argument does nothing. */
  async run(args: string, ctx: ExtensionCommandContext): Promise<void> {
    const token = args.trim();
    const action = this.prepared.get(token);
    if (!action) return;
    this.prepared.delete(token);
    let outcome: CommandOutcome;
    try {
      const result = await ctx.navigateTree(action.targetId, action.summarize ? { summarize: true } : undefined);
      outcome = { status: "done", result: { cancelled: result.cancelled } };
    } catch (error) {
      outcome = { status: "failed", message: (error instanceof Error ? error.message : "").slice(0, 300) };
    }
    this.outcomes.set(token, outcome);
    this.expire(() => this.outcomes.delete(token));
  }

  /** `command.outcome`: the outcome of a token, given once. */
  outcome(params: unknown): CommandOutcome {
    const token = (params as { token?: unknown } | undefined)?.token;
    if (typeof token !== "string" || !COMMAND_TOKEN_PATTERN.test(token)) throw new BridgeError("bad_request", "Invalid token.");
    const outcome = this.outcomes.get(token);
    this.outcomes.delete(token);
    return outcome ?? { status: "unknown" };
  }

  private expire(drop: () => void): void {
    setTimeout(drop, this.ttlMs).unref();
  }
}

function parseAction(params: unknown): BridgeAction {
  const { action, targetId, summarize } = (params ?? {}) as { action?: unknown; targetId?: unknown; summarize?: unknown };
  if (action !== "navigate_tree" || typeof targetId !== "string" || !ENTRY_ID.test(targetId) || (summarize !== undefined && typeof summarize !== "boolean")) {
    throw new BridgeError("bad_request", "Unsupported session action.");
  }
  return { action, targetId, ...(summarize ? { summarize } : {}) };
}
