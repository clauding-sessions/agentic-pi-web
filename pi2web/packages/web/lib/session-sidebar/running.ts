// What the sidebar keeps of the server's session list and running sets
// (hooks/session-sidebar/useSessionList.ts).
import { isHiddenRelation } from "@/lib/sessions/session-family";
import type { SessionInfo } from "@/lib/types";

/**
 * The running set for a polled id list: `previous` itself while it holds the
 * same ids. A new Set every 2.5 s poll would rebuild every tree row (memoized
 * by identity) and re-run everything that watches the set, for nothing.
 */
export function sameIdsOr(previous: Set<string>, ids: readonly string[]): Set<string> {
  const next = new Set(ids);
  if (next.size !== previous.size) return next;
  for (const id of next) {
    if (!previous.has(id)) return next;
  }
  return previous;
}

/**
 * The unread markers a newly loaded list still has rows for: markers of
 * deleted sessions go, and so do those of hidden family members (subagents,
 * side chats), whose completion is intentionally silent even if an older
 * client marked them unread. `marks` itself when none goes.
 */
export function listedUnreadMarks(marks: Map<string, number>, sessions: readonly SessionInfo[]): Map<string, number> {
  if (marks.size === 0) return marks;
  const eligibleIds = new Set(
    sessions
      .filter((session) => !isHiddenRelation(session.relation))
      .map((session) => session.id),
  );
  const next = new Map([...marks].filter(([id]) => eligibleIds.has(id)));
  return next.size === marks.size ? marks : next;
}
