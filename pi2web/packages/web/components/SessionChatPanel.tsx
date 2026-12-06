import { useEffect, useRef, useState, type ComponentProps } from "react";
import { ChatWindow } from "./ChatWindow";
import type { ChatInputHandle } from "@/lib/chat-input/handle";
import { useI18n } from "@/hooks/useI18n";
import type { SessionInfo } from "@/lib/types";
import { readSession } from "@/lib/api/sessions";

type ChatProps = ComponentProps<typeof ChatWindow>;

interface Props extends Pick<ChatProps, "modelsRefreshKey" | "onOpenFile" | "onOpenSubagent" | "onToolEnd" | "onFilesUploaded" | "initialPrompt" | "onInitialPromptConsumed" | "soundEnabled" | "onSoundToggle" | "playDoneSound" | "unlockAudio" | "holdAudio" | "quoteSelectionEnabled" | "onSessionForked" | "onSessionEnded" | "onOpenSettings"> {
  sessionId: string;
  running: boolean;
}

const RETRY_MS = 1000;

/**
 * A subagent's or side chat's right-panel tab: the chat, scoped to that
 * session. It is never the page's main chat: no URL, no sidebar row, and the
 * page's global shortcuts stay with the main chat. Info is fetched here because
 * a tab opens by id, and again while a run just started has no session to read.
 */
export function SessionChatPanel({ sessionId, running, ...chatProps }: Props) {
  const { t } = useI18n();
  const [info, setInfo] = useState<SessionInfo | null>(null);
  const [state, setState] = useState<"loading" | "missing" | "error">("loading");
  // Edit from here, dropped files and a failed send's text all reach the composer through this.
  const chatInputRef = useRef<ChatInputHandle | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const data = await readSession(sessionId, undefined, controller.signal);
        if (!data) {
          setState("missing");
          if (running) retry = setTimeout(() => void load(), RETRY_MS);
          return;
        }
        if (data.info) setInfo(data.info);
        else setState("error");
      } catch (error) {
        if (!(error instanceof Error && error.name === "AbortError")) setState("error");
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [sessionId, running]);

  if (info) {
    return <ChatWindow {...chatProps} session={info} sessionRunning={running} newSessionCwd={null} newSessionDraftKey={null} chatInputRef={chatInputRef} panel />;
  }
  return (
    <div role={state === "error" ? "alert" : undefined} style={{ padding: "24px 16px", color: "var(--text-dim)", fontSize: 12, textAlign: "center" }}>
      {t(state === "loading" || running ? "sessionPanel.loading" : state === "missing" ? "sessionPanel.missing" : "sessionPanel.error")}
    </div>
  );
}
