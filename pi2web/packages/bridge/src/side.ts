// Makes a new copy of a session a side chat (the server's fork route, Pi
// Web's ADR 0007): pi writes its name, the `pi-web:side` entry with the tools
// it may keep, and the hidden boundary message as its leaf. The server opens
// it again afterwards with those tools as pi's allow-list.
import { BridgeError } from "./channel.ts";
import type { ExtensionApi } from "./pi-api.ts";
import type { SideSetup } from "./protocol.ts";

const SESSION_ID = /^[\w.-]{1,128}$/;
const TOOL_NAME = /^[\w-]{1,64}$/;
const TYPE = /^[\w:.-]{1,64}$/;

export async function setupSide(pi: ExtensionApi, params: unknown): Promise<{ tools: string[] }> {
  const setup = parseSetup(params);
  const tools = pi.getActiveTools().filter((name) => setup.allowedTools.includes(name));
  pi.setSessionName(setup.name);
  pi.appendEntry(setup.metaType, { version: 1, parentSessionId: setup.parentSessionId, createdAt: setup.createdAt, tools });
  // Idle and without a turn, pi appends the message where the session ends.
  await pi.sendMessage({ customType: setup.boundary.customType, content: setup.boundary.content, display: false }, { triggerTurn: false });
  return { tools };
}

function parseSetup(params: unknown): SideSetup {
  const p = (params ?? {}) as Partial<SideSetup>;
  const ok =
    typeof p.parentSessionId === "string" && SESSION_ID.test(p.parentSessionId) &&
    typeof p.createdAt === "string" && !Number.isNaN(Date.parse(p.createdAt)) &&
    typeof p.name === "string" && p.name.length > 0 && p.name.length <= 200 &&
    Array.isArray(p.allowedTools) && p.allowedTools.length <= 64 && p.allowedTools.every((n) => typeof n === "string" && TOOL_NAME.test(n)) &&
    typeof p.metaType === "string" && TYPE.test(p.metaType) &&
    typeof p.boundary?.customType === "string" && TYPE.test(p.boundary.customType) &&
    typeof p.boundary.content === "string" && p.boundary.content.length <= 4_000;
  if (!ok) throw new BridgeError("bad_request", "Invalid side chat setup.");
  return p as SideSetup;
}
