// The notices of a reply as it ends (pi's `notices.*`, #1265): a running
// session's scan state (session-files' NoticeTracker), started from its file
// and fed with its events, so an assistant `message_end` carries its
// `transcriptNotices` before pi has written the entry, as in Pi Web. Entries
// pi appends during the run (cache warming, T6.6/3) move the scan as they come. The
// settings are read again whenever a run starts. Registered before the
// session's adapter, which passes the field on with the event.
import { readNoticeSettings, TrustStore, type NoticeFlags } from "@pi2web/pi-config";
import type { ServerContext, SessionProcess } from "@pi2web/server";
import { NoticeTracker, readSessionCached, shownNotices, type SessionEntry } from "@pi2web/session-files";
import { isRecord } from "@pi2web/shared/is-record";

const OFF: NoticeFlags = { cacheMisses: false, cacheWarming: false, compactionCosts: false, reasoningDrops: false };

export function trackLiveNotices(proc: SessionProcess, ctx: ServerContext): void {
  let tracker = new NoticeTracker();
  let settings = OFF;
  const refresh = async () => {
    const trusted = await new TrustStore(ctx.config.piAgentDir).status(proc.cwd, ctx.config.home).then((s) => s.trusted, () => false);
    settings = await readNoticeSettings(ctx.config.piAgentDir, proc.cwd, trusted).catch(() => OFF);
  };
  void refresh();
  // What the file holds so far; a session pi has not written yet starts empty.
  if (proc.sessionFile) void readSessionCached(proc.sessionFile).then((contents) => (tracker = new NoticeTracker(contents.entries)), () => undefined);
  proc.client.onEvent((event) => {
    if (event.type === "agent_start") void refresh();
    else if (event.type === "compaction_end") tracker.compacted();
    else if (event.type === "entry_appended" && isRecord(event.entry) && typeof event.entry.type === "string") tracker.appended(event.entry as SessionEntry);
    else if (event.type === "message_end" && isRecord(event.message) && event.message.role === "assistant") {
      const notices = shownNotices(tracker.assistantEnded(event.message), settings);
      if (notices.length > 0) (event as Record<string, unknown>).transcriptNotices = notices;
    }
  });
}
