// Under the transcript while something runs: the agent's phase (or compacting), a running `!`
// command's card, and its last output lines as pi's TUI previews them.
import type { AgentSessionController } from "@/hooks/useAgentSession";
import { useI18n } from "@/hooks/useI18n";
import { phaseLabel } from "@/lib/agent-session/chat-phase-label";
import { liveOutputPreview, LIVE_OUTPUT_PREVIEW_LINES } from "@/lib/transcript/message-display";
import type { BashExecutionMessage } from "@/lib/types";
import { MessageView } from "../MessageView";

export function RunStatus({ agent, hasStreamingContent, sessionId, onOpenSubagent }: {
  agent: AgentSessionController;
  hasStreamingContent: boolean;
  sessionId: string | undefined;
  onOpenSubagent?: (sessionId: string, label: string) => void;
}) {
  const { t } = useI18n();
  const { agentRunning, isCompacting, agentPhase, queuedMessages, bashRunning, pendingBash } = agent;
  const queued = (queuedMessages?.steering.length ?? 0) + (queuedMessages?.followUp.length ?? 0);
  return (
    <>
      {(agentRunning || isCompacting) && !hasStreamingContent && (agentPhase || isCompacting) && (
        <div className="break-words py-2 text-[13px] text-text-muted">
          <span className="animate-[pulse_1.5s_infinite]">{phaseLabel(agentPhase, t, isCompacting, queued)}</span>
        </div>
      )}

      {bashRunning && !pendingBash && (
        <div className="py-2 text-[13px] text-text-muted">
          <span className="animate-[pulse_1.5s_infinite]">{t("chat.runningCommand")}</span>
        </div>
      )}

      {pendingBash && (
        <MessageView
          message={{
            role: "bashExecution",
            command: pendingBash.command,
            output: "",
            ...pendingBash.result,
            excludeFromContext: pendingBash.excludeFromContext,
            // Its own card: a later command's does not open because this one was opened.
            timestamp: pendingBash.startedAt,
          } as BashExecutionMessage}
          sessionId={sessionId}
          onOpenSubagent={onOpenSubagent}
        />
      )}
      {pendingBash?.liveOutput && !pendingBash.result && (
        // Its last lines while it runs, at most as many rows once wrapped, as pi's TUI previews a
        // command: the box keeps the bottom rows, a long line's end.
        <div
          aria-live="off"
          className="rounded-md border border-border px-2.5 py-1.5 font-mono text-[12px] leading-[1.45] text-text-muted"
          style={{ marginTop: -2, background: "var(--tool-bg)" }}
        >
          <pre
            className="m-0 flex flex-col justify-end overflow-hidden whitespace-pre-wrap break-words"
            style={{ maxHeight: `${LIVE_OUTPUT_PREVIEW_LINES * 1.45}em` }}
          >
            <span>{liveOutputPreview(pendingBash.liveOutput)}</span>
          </pre>
        </div>
      )}
    </>
  );
}
