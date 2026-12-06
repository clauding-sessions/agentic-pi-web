import { Component, type ReactNode, type Ref, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/browser/clipboard";
import type { DebugClientSession } from "@/lib/debug/debug-types";
import type { SessionInfo } from "@/lib/types";
import { sessionRowTitle } from "@/lib/session-tree/title";
import { debugServerClock } from "@/lib/debug/format";
import {
  createDebugPoller,
  DEBUG_POLL_MS,
  DEBUG_TICK_MS,
  type DebugPageReading,
  type DebugPoller,
  type DebugServerReading,
  debugTargetSessionId,
  EMPTY_DEBUG_SERVER_READING,
  readClientSession,
  readDebugPage,
} from "@/lib/debug/poller";
import {
  debugPollSample,
  type DebugSamples,
  type DebugTitleOf,
  type DebugViewContext,
  EMPTY_DEBUG_SAMPLES,
  pushDebugSample,
  runningPollSample,
} from "@/lib/debug/display";
import { debugIssues, debugVerdict } from "@/lib/debug/issues";
import { groupDebugSessions } from "@/lib/debug/sessions";
import { createDebugPanelEscapeListener } from "@/lib/debug/escape";
import type { Translate } from "@/lib/i18n/types";
import { requestDebugSnapshot } from "@/lib/api/debug";
import { IssueList, VerdictView } from "./debug/DebugMarks";
import { PageColumn } from "./debug/PageColumn";
import { PageList, ServerHead, SessionList } from "./debug/ServerColumn";

/**
 * The top bar's Debug panel: how this page talks to the server (its event stream, its lease, the
 * other streams it holds) and what the server holds for the selected session and overall. It only
 * reads: the chat's snapshot through a reader that reads refs, page-level bookkeeping
 * (lib/debug/page-debug.ts), and `GET /api/agent/debug` every 2 s, which starts, renews and reconnects
 * nothing. Its clocks live here, not in AppShell, so a tick renders the panel alone. The sidebar
 * shows nothing: the panel lists the server's sessions itself.
 */

interface Props {
  /** The chat's snapshot reader, registered by ChatWindow; read in the tick, never in render. */
  readerRef: RefObject<(() => DebugClientSession) | null>;
  selectedSessionId: string | null;
  /** AppShell's session catalog: names and projects for the sessions the server lists. */
  sessions: readonly SessionInfo[];
  /** Escape; `restoreFocus`: focus was inside the panel, so it goes back to the Debug button. */
  onClose(restoreFocus: boolean): void;
}

/** Keeps a render error in the panel from taking the page down with it. */
export class DebugPanelBoundary extends Component<{ fallback: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Debug panel failed:", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="status"
        style={{ padding: "10px 16px", background: "var(--bg-panel)", borderBottom: "1px solid var(--border)", color: "var(--text-muted)", fontSize: 12 }}
      >
        {this.props.fallback}
      </div>
    );
  }
}

export function DebugPanel({ readerRef, selectedSessionId, sessions, onClose }: Props) {
  const { t } = useI18n();
  const selectedRef = useRef(selectedSessionId);
  selectedRef.current = selectedSessionId;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pollerRef = useRef<DebugPoller | null>(null);
  const disposedRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  // The running poll's last record seen, so each poll is one sample.
  const lastRunningAtRef = useRef<number | null>(null);
  const [page, setPage] = useState<DebugPageReading | null>(null);
  const [server, setServer] = useState<DebugServerReading>(EMPTY_DEBUG_SERVER_READING);
  const [samples, setSamples] = useState<DebugSamples>(EMPTY_DEBUG_SAMPLES);
  const [copied, setCopied] = useState(false);
  // What the view shows while the mouse rests on something with a tooltip: each tick would rewrite
  // the title under it, and the browser hides and shows again a tooltip whose text changed, so it
  // flickered every second. Readings go on underneath; the view catches up as the mouse moves off.
  const [held, setHeld] = useState<HeldView | null>(null);
  const liveRef = useRef<HeldView>({ page, server, samples });
  liveRef.current = { page, server, samples };

  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    let heldOn: Element | null = null;
    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const titled = event.target instanceof Element ? event.target.closest("[title]") : null;
      const target = titled && section.contains(titled) ? titled : null;
      if (target === heldOn) return;
      heldOn = target;
      // Another tooltip: the view as it is now, held from here.
      setHeld(target ? liveRef.current : null);
    };
    const onPointerLeave = () => {
      heldOn = null;
      setHeld(null);
    };
    section.addEventListener("pointerover", onPointerOver);
    section.addEventListener("pointerleave", onPointerLeave);
    return () => {
      section.removeEventListener("pointerover", onPointerOver);
      section.removeEventListener("pointerleave", onPointerLeave);
    };
  }, []);

  useEffect(() => {
    disposedRef.current = false;
    const poller = createDebugPoller({
      request: requestDebugSnapshot,
      sessionId: () => debugTargetSessionId(readClientSession(readerRef.current).client, selectedRef.current),
      isVisible: () => document.visibilityState === "visible",
      onReading: (reading) => {
        setServer(reading);
        const sample = debugPollSample(reading);
        if (sample) setSamples((current) => ({ ...current, poll: pushDebugSample(current.poll, sample) }));
      },
    });
    pollerRef.current = poller;
    const read = () => {
      const reading = readDebugPage(readerRef.current, poller.inFlightSince());
      setPage(reading);
      const last = reading.runningPoll?.last ?? null;
      if (last && last.at !== lastRunningAtRef.current) {
        lastRunningAtRef.current = last.at;
        const sample = runningPollSample(last);
        if (sample) setSamples((current) => ({ ...current, running: pushDebugSample(current.running, sample) }));
      }
    };
    read();
    poller.poll();
    const tick = window.setInterval(() => {
      // A hidden page shows nothing: no render each second for it, as the poll pauses too.
      if (document.visibilityState !== "visible") return;
      read();
      // A session picked in the sidebar: ask about it now, not at the next poll.
      poller.sync();
    }, DEBUG_TICK_MS);
    const pollTimer = window.setInterval(() => poller.poll(), DEBUG_POLL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      read();
      poller.poll();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      // Disposed first: an answer still on its way never reaches the state.
      disposedRef.current = true;
      poller.dispose();
      pollerRef.current = null;
      window.clearInterval(tick);
      window.clearInterval(pollTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, [readerRef]);

  useEffect(() => {
    pollerRef.current?.sync();
  }, [selectedSessionId]);

  // Escape closes the panel. On `document`, so it runs after whatever is nearer (a menu, ChatInput
  // stopping a run, React's own handlers, which run from `document` first) and before the window's
  // Stop shortcut, which a handled Escape skips.
  useEffect(() => {
    const handleKeyDown = createDebugPanelEscapeListener(
      document,
      () => sectionRef.current,
      (restoreFocus) => onCloseRef.current(restoreFocus),
    );
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleCopy = () => {
    const payload = { client: page, server: server.reply };
    void copyText(JSON.stringify(payload, null, 2)).then(() => {
      if (disposedRef.current) return;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      setCopied(true);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1400);
    }, () => {});
  };

  const shown = held ?? { page, server, samples };
  return (
    <DebugPanelView
      page={shown.page}
      server={shown.server}
      samples={shown.samples}
      selectedSessionId={selectedSessionId}
      sessions={sessions}
      copied={copied}
      onCopy={handleCopy}
      t={t}
      sectionRef={sectionRef}
    />
  );
}

interface HeldView {
  page: DebugPageReading | null;
  server: DebugServerReading;
  samples: DebugSamples;
}

interface ViewProps {
  page: DebugPageReading | null;
  server: DebugServerReading;
  /** Round trips of the panel's poll and the sidebar's running poll, newest last. */
  samples?: DebugSamples;
  selectedSessionId: string | null;
  sessions: readonly SessionInfo[];
  copied: boolean;
  onCopy(): void;
  t: Translate;
  /** The panel's element, for the Escape that closes it to tell whether focus was inside. */
  sectionRef?: Ref<HTMLElement>;
}

/** The panel itself, from what DebugPanel read; pure, so tests render it from fixtures. */
export function DebugPanelView({ page, server, samples = EMPTY_DEBUG_SAMPLES, selectedSessionId, sessions, copied, onCopy, t, sectionRef }: ViewProps) {
  const now = page?.at ?? server.receivedAt ?? 0;
  const client = page?.client ?? null;
  const targetSessionId = debugTargetSessionId(client, selectedSessionId);
  const reply = server.reply;
  const clock = reply && server.receivedAt !== null ? debugServerClock(reply.now, server.receivedAt, now) : null;
  // An answer about the session the panel shows: the poll drops the others, but one may still be
  // on screen for a second after the chat moved on.
  const detail = reply?.session && reply.session.sessionId === targetSessionId ? reply.session : null;
  const myHolder = client?.pageId ?? null;
  const byId = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions]);
  const titleOf = useMemo<DebugTitleOf>(() => (id) => {
    const info = byId.get(id);
    return info ? sessionRowTitle(info) : null;
  }, [byId]);
  const groups = useMemo(() => (reply ? groupDebugSessions(reply.sessions, byId, targetSessionId) : null), [reply, byId, targetSessionId]);
  const issues = page ? debugIssues({ page, server, detail, t, titleOf }) : [];
  const verdict = debugVerdict(page, server, issues);
  const ctx: DebugViewContext = { t, now, clock, myHolder, titleOf };

  return (
    <section ref={sectionRef} className="debug-panel" aria-label={t("debug.panelLabel")}>
      <div className="debug-panel-header">
        <span className="debug-panel-heading" title={t("debug.readOnly")}>{t("debug.title")}</span>
        {/* Plain text, no live region: a screen reader would read out every change. */}
        <VerdictView verdict={verdict} t={t} />
        <button type="button" className="debug-panel-copy" onClick={onCopy} title={t("debug.copyTitle")}>
          {copied ? t("debug.copied") : t("debug.copyJson")}
        </button>
      </div>
      {page !== null && (
        <div className="debug-panel-scroll">
          {issues.length > 0 && <IssueList issues={issues} />}
          {/* What this page holds and measures; what the server holds (its totals and the pages
              connected to it); the sessions it holds, the chat's details under its own row. Three
              columns on a wide panel, the sessions under the server's on a narrower one, all one
              above the other on a phone. */}
          <div className="debug-cols">
            <PageColumn page={page} samples={samples} reply={reply} ctx={ctx} />
            <div className="debug-col debug-col-server">
              <ServerHead reply={reply} ctx={ctx} />
              <PageList reply={reply} ctx={ctx} />
            </div>
            <div className="debug-col debug-col-sessions">
              <SessionList reply={reply} detail={detail} groups={groups} targetSessionId={targetSessionId} sources={page.sources} ctx={ctx} />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
