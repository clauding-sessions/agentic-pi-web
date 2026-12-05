// A side chat starts as "Side chat"; its first question names it (its first
// line, shortened), as Pi Web's wrapper did. Commands name nothing, and a name
// given since (/name, the selected text it was asked about) stays.
import type { SessionProcess } from "@pi2web/server";
import { SIDE_SESSION_NAME, sideChatNameFrom } from "@pi2web/shared/side-chat";

export async function nameSideChat(proc: SessionProcess, message: unknown): Promise<void> {
  if (proc.relation !== "side" || typeof message !== "string") return;
  const name = sideChatNameFrom(message);
  if (!name) return;
  const state = (await proc.client.request({ type: "get_state" }, { timeoutMs: 10_000 })) as { sessionName?: unknown };
  if (state.sessionName !== SIDE_SESSION_NAME) return;
  await proc.client.request({ type: "set_session_name", name }, { timeoutMs: 10_000 });
}
