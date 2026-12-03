// The permission gate (T7.4): before every tool call, a codemode script's
// calls included, the server's rules decide (modules/permissions). An asked
// call becomes pi's own select dialog, which the browser shows like any
// extension's; Stop closes it, and a closed dialog denies. Without the
// server's answer nothing runs: a gate that cannot ask must not open.
import type { Peer } from "./channel.ts";
import type { ExtensionApi, ExtensionContext, ToolCallEvent } from "./pi-api.ts";
import { PERMISSION_CHOICES, TO_SERVER, type PermissionAnswer } from "./protocol.ts";

const UNCHECKED = "Pi2Web could not check this tool call against its permission rules, so it was blocked.";
const DENIED = "The user denied this tool call. Do not try to reach the same result another way; ask the user instead.";

function parseAnswer(value: unknown): PermissionAnswer | undefined {
  const a = value as Partial<Record<string, unknown>> | undefined;
  if (a?.action === "allow") return { action: "allow" };
  if (a?.action === "deny" && typeof a.reason === "string") return { action: "deny", reason: a.reason };
  if (a?.action === "ask" && typeof a.title === "string" && typeof a.token === "string") return { action: "ask", title: a.title, token: a.token };
  return undefined;
}

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

export async function checkToolCall(peer: Peer | undefined, event: ToolCallEvent, ctx: ExtensionContext): Promise<{ block: true; reason: string } | undefined> {
  if (!peer) return { block: true, reason: UNCHECKED };
  const input = event.input as Record<string, unknown> | undefined;
  const command = text(input?.command);
  const path = text(input?.path);
  let answer: PermissionAnswer | undefined;
  try {
    answer = parseAnswer(await peer.request(TO_SERVER.permissionCheck, { toolCallId: event.toolCallId, toolName: event.toolName, ...(command !== undefined ? { command } : {}), ...(path !== undefined ? { path } : {}) }));
  } catch {
    answer = undefined;
  }
  if (!answer) return { block: true, reason: UNCHECKED };
  if (answer.action === "allow") return undefined;
  if (answer.action === "deny") return { block: true, reason: answer.reason };
  if (!ctx.hasUI) return { block: true, reason: UNCHECKED };
  const choices = [PERMISSION_CHOICES.allow, PERMISSION_CHOICES.allowSession, PERMISSION_CHOICES.deny];
  const choice = await ctx.ui.select(answer.title, choices, { ...(ctx.signal ? { signal: ctx.signal } : {}), blockedKind: "permission" }).catch(() => undefined);
  // The server closes the dialog on every page if pi closed it alone (Stop), and remembers an allowance.
  await peer.request(TO_SERVER.permissionSettled, { token: answer.token, remember: choice === PERMISSION_CHOICES.allowSession }).catch(() => undefined);
  if (choice === PERMISSION_CHOICES.allow || choice === PERMISSION_CHOICES.allowSession) return undefined;
  return { block: true, reason: DENIED };
}

/** Registered when the bridge loads, before any session starts: no call runs unchecked. */
export function registerPermissionGate(pi: ExtensionApi, peer: () => Peer | undefined): void {
  pi.on("tool_call", (event, ctx) => checkToolCall(peer(), event, ctx));
}
