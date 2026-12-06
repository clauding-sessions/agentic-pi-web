// A side chat (`POST /api/sessions/:id/fork` with `{ side: true }`, Pi Web's
// ADR 0007): pi copies the branch the parent is on (copySessionBranch, T7.3/1),
// and the copy's bridge makes it a side chat (packages/bridge/src/side.ts).
// Its pi is then stopped: the next start reads the side entry and runs with
// only the tools it names, and no MCP server
// (packages/server/src/session-relation.ts).
import { TO_BRIDGE } from "@pi2web/bridge";
import { copySessionBranch, type ServerContext } from "@pi2web/server";
import { SIDE_BOUNDARY_MESSAGE_TYPE, SIDE_BOUNDARY_TEXT, SIDE_META_TYPE, SIDE_SESSION_NAME, SIDE_TOOLS, sideChatNameFromText } from "@pi2web/shared/side-chat";
import { z } from "zod";
import { copyLeaf } from "./live.ts";

const SetupAnswer = z.object({ tools: z.array(z.string().max(64)).max(64) });

export class SideChatError extends Error {}

/** Copies the parent (`sourcePath`, in `cwd`) into a new side chat; answers its id. */
export async function createSideChat(ctx: ServerContext, parentId: string, sourcePath: string, cwd: string, name?: string): Promise<string> {
  // The branch the parent's pi is on, which may not be the file's last entry (a move in the tree).
  const copy = await copySessionBranch(ctx.processes, { file: sourcePath, position: "at", entryId: await copyLeaf(ctx, parentId, sourcePath) }).catch((error: unknown) => {
    throw new SideChatError(error instanceof Error ? error.message : "pi could not copy the session.");
  });
  const sessionId = copy.sessionId;
  const proc = await ctx.processes.open({ sessionFile: copy.file, cwd, sessionId });
  try {
    const bridge = proc.bridge && (await proc.bridge.waitConnected(5_000)) ? proc.bridge : undefined;
    if (!bridge) throw new SideChatError("Side chats need pi's bridge, which is not connected.");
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
