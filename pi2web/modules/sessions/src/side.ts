// A side chat (`POST /api/sessions/:id/fork` with `{ side: true }`, Pi Web's
// ADR 0007): pi copies the session (`--fork`), the copy is moved to the
// parent's active entry when pi holds another one, and the copy's bridge makes
// it a side chat (packages/bridge/src/side.ts). Its pi is then stopped: the
// next start reads the side entry and runs with only the tools it names, and
// no MCP server (packages/server/src/session-relation.ts).
import { randomUUID } from "node:crypto";
import { TO_BRIDGE } from "@pi2web/bridge";
import { runBridgeAction, type ServerContext } from "@pi2web/server";
import { SIDE_BOUNDARY_MESSAGE_TYPE, SIDE_BOUNDARY_TEXT, SIDE_META_TYPE, SIDE_SESSION_NAME, SIDE_TOOLS, sideChatNameFromText } from "@pi2web/shared/side-chat";
import { z } from "zod";
import { readLiveSession } from "./live.ts";

const SetupAnswer = z.object({ tools: z.array(z.string().max(64)).max(64) });

export class SideChatError extends Error {}

/** Copies the parent (`sourcePath`, in `cwd`) into a new side chat; answers its id. */
export async function createSideChat(ctx: ServerContext, parentId: string, sourcePath: string, cwd: string, name?: string): Promise<string> {
  // The branch the parent's pi is on, which may not be the file's last entry (a move in the tree).
  const parentLeaf = (await readLiveSession(ctx, parentId))?.contents.leafId ?? null;
  const sessionId = randomUUID();
  const proc = await ctx.processes.open({ forkFrom: sourcePath, cwd, sessionId });
  try {
    const bridge = proc.bridge && (await proc.bridge.waitConnected(5_000)) ? proc.bridge : undefined;
    if (!bridge) throw new SideChatError("Side chats need pi's bridge, which is not connected.");
    const copyLeaf = (await readLiveSession(ctx, sessionId))?.contents.leafId ?? null;
    if (parentLeaf && parentLeaf !== copyLeaf) {
      const moved = await runBridgeAction(proc, { action: "navigate_tree", targetId: parentLeaf });
      if (moved.cancelled) throw new SideChatError("An extension kept the side chat from starting at the parent's current message.");
    }
    await bridge.request(
      TO_BRIDGE.sideSetup,
      {
        parentSessionId: parentId,
        createdAt: new Date().toISOString(),
        name: (name && sideChatNameFromText(name)) || SIDE_SESSION_NAME,
        allowedTools: [...SIDE_TOOLS],
        boundary: { customType: SIDE_BOUNDARY_MESSAGE_TYPE, content: SIDE_BOUNDARY_TEXT },
        metaType: SIDE_META_TYPE,
      },
      SetupAnswer,
    );
  } finally {
    // Started again by the page, with the side chat's tools.
    await ctx.processes.close(sessionId);
  }
  return sessionId;
}
