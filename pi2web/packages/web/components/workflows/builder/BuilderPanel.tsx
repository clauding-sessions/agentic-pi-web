"use client";

// [agentic-fork] The builder panel (10-builder.md §4): the builder session's chat, embedded like the
// transcript tab; before the session exists, a prompt field with examples. Resizable 360–480 px.

import { lazyComponent } from "@/lib/lazy-component";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { Spinner, WfIcon } from "../icons";

const SessionChatPanel = lazyComponent(() => import("@/components/SessionChatPanel").then((module) => module.SessionChatPanel));

const WIDTH_KEY = "pi-workflow-builder-width";
const MIN_WIDTH = 360;
const MAX_WIDTH = 480;

function storedWidth(): number {
  try {
    const value = Number(window.localStorage.getItem(WIDTH_KEY));
    return value >= MIN_WIDTH && value <= MAX_WIDTH ? value : 420;
  } catch {
    return 420;
  }
}

export const BUILDER_EXAMPLES = ["workflows.builder.example1", "workflows.builder.example2", "workflows.builder.example3"] as const;

export function BuilderPrompt({ busy, onSend, autoFocus, examples }: { busy: boolean; onSend: (message: string) => void; autoFocus?: boolean; examples?: boolean }) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const submit = () => {
    const message = text.trim();
    if (!message || busy) return;
    onSend(message);
    setText("");
  };
  return (
    <form className="wf-builder-prompt" onSubmit={(event) => {
      event.preventDefault();
      submit();
    }}>
      <textarea
        className="wf-input"
        rows={3}
        value={text}
        autoFocus={autoFocus}
        placeholder={t("workflows.builder.placeholder")}
        aria-label={t("workflows.builder.placeholder")}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <div className="wf-row">
        {examples && (
          <span className="wf-builder-chips">
            {BUILDER_EXAMPLES.map((key) => (
              <button key={key} type="button" className="wf-chip" onClick={() => setText(t(key))}>{t(`${key}Short`)}</button>
            ))}
          </span>
        )}
        <span className="wf-spacer" />
        <button type="submit" className="wf-btn wf-btn-primary" disabled={busy || !text.trim()} aria-label={t("workflows.builder.send")}>
          {busy ? <Spinner size={14} /> : <WfIcon name="send" size={14} />} {t("workflows.builder.send")}
        </button>
      </div>
    </form>
  );
}

export function BuilderPanel({ sessionId, busy, empty, onSend, onClose }: {
  sessionId: string | null;
  busy: boolean;
  empty: boolean;
  onSend: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [width, setWidth] = useState(420);
  const drag = useRef<{ x: number; width: number } | null>(null);
  useEffect(() => setWidth(storedWidth()), []);
  useEffect(() => {
    try {
      window.localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      // the width is a convenience
    }
  }, [width]);
  return (
    <aside className="wf-builder" style={{ width }} aria-label={t("workflows.builder.title")}>
      <div
        className="wf-builder-resize"
        role="separator"
        aria-orientation="vertical"
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        aria-valuenow={width}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") setWidth((value) => Math.min(MAX_WIDTH, value + 20));
          if (event.key === "ArrowRight") setWidth((value) => Math.max(MIN_WIDTH, value - 20));
        }}
        onPointerDown={(event) => {
          drag.current = { x: event.clientX, width };
          (event.target as HTMLElement).setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          setWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, drag.current.width + drag.current.x - event.clientX)));
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      />
      <header className="wf-builder-head">
        <WfIcon name="sparkles" size={16} />
        <h2>{t("workflows.builder.title")}</h2>
        <span className="wf-spacer" />
        {sessionId && (
          <a className="wf-icon-btn" href={`/?session=${encodeURIComponent(sessionId)}`} target="_blank" rel="noreferrer" aria-label={t("workflows.agent.openInChat")} title={t("workflows.agent.openInChat")}>
            <WfIcon name="external" size={14} />
          </a>
        )}
        <button type="button" className="wf-icon-btn" aria-label={t("workflows.close")} onClick={onClose}><WfIcon name="x" size={16} /></button>
      </header>
      {sessionId ? (
        <div className="wf-builder-chat">
          <SessionChatPanel key={sessionId} sessionId={sessionId} running />
        </div>
      ) : (
        <div className="wf-builder-intro">
          <p className="wf-muted">{t("workflows.builder.intro")}</p>
          <BuilderPrompt busy={busy} onSend={onSend} autoFocus examples={empty} />
        </div>
      )}
    </aside>
  );
}
