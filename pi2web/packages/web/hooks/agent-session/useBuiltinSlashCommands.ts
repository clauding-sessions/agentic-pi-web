// The slash commands pi's TUI runs itself, not the agent: /compact, /auto-compact, /reload,
// /name, /session, a bare /mcp, /copy, /clone and /side, and the side chat they and the
// selected-text popover start.
import { useCallback, type RefObject } from "react";
import type { BuiltinSlashCommandResult, SlashCommandInfo } from "@/lib/agent-session/agent-session-types";
import type { ChatInputHandle } from "@/lib/chat-input/handle";
import { sendAgentCommand, type AgentStateResponse } from "@/lib/api/agent";
import { createSideChat, SIDE_REFUSAL_MESSAGES } from "@/lib/api/side-chat";
import { copyText } from "@/lib/browser/clipboard";
import type { TranslationParams } from "@/lib/i18n/types";
import { bareMcpOpensSettings } from "@/lib/agent-session/mcp-command";
import type { NoticeType } from "@/lib/agent-session/notice-queue";
import type { SessionStatsInfo } from "@/lib/pi-types";
import { formatSessionSummary } from "@/lib/sessions/session-stats-format";
import type { SettingsSection } from "@/lib/settings/settings-navigation";
import type { SessionInfo } from "@/lib/types";
import type { RunState } from "./useRunState";
import type { SessionRuntime } from "./useSessionRuntime";
import type { SessionUsage } from "./useSessionUsage";

interface LastAssistantTextResponse {
  text?: string;
}

interface Options {
  session: SessionInfo | null;
  runtime: SessionRuntime;
  run: Pick<RunState, "isCompacting" | "setAutoCompactionEnabled">;
  usage: Pick<SessionUsage, "sessionStats" | "setSessionStatsOverride">;
  newSession: { ensureNewSession: () => Promise<string | null>; promoteNewSession: () => void };
  handleCompact: (customInstructions?: string) => Promise<boolean>;
  loadSession: (sid: string, showLoading?: boolean, includeState?: boolean) => Promise<unknown>;
  loadTools: (sid: string) => Promise<unknown>;
  loadSlashCommands: () => Promise<unknown>;
  loadModels: () => Promise<void>;
  slashCommandsForMcp: () => Promise<SlashCommandInfo[] | null>;
  /** What `/clone` copies: the shown leaf, or the entries a run appended past it. */
  clone: {
    activeLeafId: string | null;
    entryIdsRef: RefObject<string[]>;
    appendedLeafRef: RefObject<{ base: string | null; lastEntryId: string; leafId: string } | null>;
  };
  chatInputRef?: RefObject<ChatInputHandle | null>;
  onOpenSettings?: (section: SettingsSection) => void;
  onSessionStatsPanelOpen?: () => void;
  onSessionForked?: (newSessionId: string, session?: SessionInfo) => void;
  onSideSession?: (session: SessionInfo, prompt: string | null) => void;
  addNotice: (notice: { message: string; type?: NoticeType }) => void;
  translate: (key: string, params?: TranslationParams) => string;
}

export function useBuiltinSlashCommands({
  session, runtime, run, usage, newSession, handleCompact, loadSession, loadTools, loadSlashCommands, loadModels, slashCommandsForMcp, clone,
  chatInputRef, onOpenSettings, onSessionStatsPanelOpen, onSessionForked, onSideSession, addNotice, translate,
}: Options) {
  const { sessionIdRef, agentRunningRef, bashRunningRef } = runtime;
  const { isCompacting, setAutoCompactionEnabled } = run;
  const { sessionStats, setSessionStatsOverride } = usage;
  const { ensureNewSession, promoteNewSession } = newSession;
  const { activeLeafId, entryIdsRef, appendedLeafRef } = clone;

  /**
   * Fork this session into a side chat and open its tab: `/side` and the selected-text
   * popover. `prompt` is its first message, `name` what to call it instead of that
   * message's first line. Answers the refusal to show, or null.
   */
  const startSideChat = useCallback(async (prompt: string | null, name?: string): Promise<string | null> => {
    // The route refuses these too; a tab has nowhere to open another tab from.
    const relationKind = session?.relation?.kind;
    if (relationKind === "side" || relationKind === "subagent") return translate(SIDE_REFUSAL_MESSAGES[relationKind]);
    // Unlike the other built-ins, no ensureNewSession(): forking a session
    // that does not exist yet has nothing to inherit.
    const sourceId = sessionIdRef.current;
    if (!sourceId) return translate("sideChat.error.noSession");
    const result = await createSideChat(sourceId, translate, name);
    if ("error" in result) return result.error;
    onSideSession?.(result.session, prompt);
    return null;
  }, [onSideSession, session?.relation?.kind, sessionIdRef, translate]);

  const handleBuiltinSlashCommand = useCallback(async (text: string): Promise<BuiltinSlashCommandResult> => {
    if (!text.startsWith("/")) return { handled: false };
    const match = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!match) return { handled: false };
    const [, commandName, rawArgs = ""] = match;
    const args = rawArgs.trim();
    const sid = sessionIdRef.current ?? await ensureNewSession();
    const complete = (result: BuiltinSlashCommandResult): BuiltinSlashCommandResult => {
      if (!result.handled) return result;
      if (result.error) {
        addNotice({ type: "error", message: result.error });
      } else if (!result.action) {
        // A command that opens a panel says nothing: the panel is the answer.
        addNotice({ type: "success", message: result.message ?? "Command completed" });
      }
      return result;
    };

    try {
      switch (commandName) {
        case "compact": {
          if (!sid || isCompacting) return complete({ handled: true, error: "No active session to compact" });
          // Detached on purpose. This must resolve now: runBuiltinCommand holds
          // the composer's fieldset disabled until the command resolves, and the
          // compact POST blocks for the whole compaction, which read as an input
          // box that stopped taking text until the session was switched away and
          // back. The compaction reports itself (Compacting status, Stop
          // compaction, result banner, error), so no completion notice here.
          // A failed compaction gives its instructions back, as the awaited command
          // left them in the composer.
          void handleCompact(args || undefined).then((compacted) => {
            if (!compacted && args) chatInputRef?.current?.prependText(`/compact ${args}`);
          });
          return complete({ handled: true, action: "compact" });
        }

        case "auto-compact": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          // Read the live wrapper (this POST starts it if idle) so the toggle
          // follows settings.json, not the React default of `true`.
          const liveState = await sendAgentCommand<AgentStateResponse>(sid, { type: "get_state" });
          const nextEnabled = !(liveState?.autoCompactionEnabled ?? true);
          await sendAgentCommand(sid, {
            type: "set_auto_compaction",
            enabled: nextEnabled,
          });
          setAutoCompactionEnabled(nextEnabled);
          return complete({
            handled: true,
            message: nextEnabled
              ? "Auto-compaction enabled"
              : "Auto-compaction disabled",
          });
        }

        case "reload": {
          if (!sid) return complete({ handled: true, error: "No active session to reload" });
          await sendAgentCommand(sid, { type: "reload" });
          await Promise.all([
            loadSession(sid, false, true),
            loadTools(sid),
            loadSlashCommands(),
            loadModels(),
          ]);
          return complete({ handled: true, message: "Reloaded session resources" });
        }

        case "name": {
          if (!sid) return complete({ handled: true, error: "No active session to name" });
          if (!args) return complete({ handled: true, error: "Usage: /name <name>" });
          await sendAgentCommand(sid, { type: "set_session_name", name: args });
          if (await loadSession(sid)) promoteNewSession();
          return complete({ handled: true, message: `Session renamed to ${args}` });
        }

        case "session": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          if (!onSessionStatsPanelOpen) return complete({ handled: true, message: formatSessionSummary(sessionStats, translate) });
          const stats = await sendAgentCommand<SessionStatsInfo>(sid, { type: "get_session_stats" });
          if (stats) {
            setSessionStatsOverride(stats);
          }
          onSessionStatsPanelOpen();
          return complete({ handled: true, action: "openSessionStats" });
        }

        case "mcp": {
          // Only a bare /mcp, and only when pi's built-in MCP extension owns it or
          // nothing does (lib/agent-session/mcp-command.ts): another extension's /mcp is sent as
          // before, and so is every subcommand, since `/mcp login`, `logout` and
          // `reconnect` act on this session's own connections. Returning before
          // onSend leaves no "/mcp" bubble and no sidebar row for a new chat; a
          // streaming run is not touched.
          if (args || !onOpenSettings) return { handled: false };
          const commands = await slashCommandsForMcp();
          if (!commands || !bareMcpOpensSettings(commands)) return { handled: false };
          onOpenSettings("mcp");
          return complete({ handled: true, action: "openSettings" });
        }

        case "copy": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          const data = await sendAgentCommand<LastAssistantTextResponse>(sid, { type: "get_last_assistant_text" });
          const textToCopy = data?.text ?? "";
          if (!textToCopy) return complete({ handled: true, error: "No assistant message to copy" });
          // copyText falls back to execCommand where navigator.clipboard is
          // missing: a page served over plain HTTP from a LAN address.
          await copyText(textToCopy);
          return complete({ handled: true, message: "Copied last assistant message" });
        }

        case "clone": {
          if (!sid) return complete({ handled: true, error: "No active session to clone" });
          if (agentRunningRef.current || bashRunningRef.current) {
            return complete({ handled: true, error: "Cannot clone while the session is running" });
          }
          const appended = appendedLeafRef.current;
          const result = await sendAgentCommand<{ cancelled?: boolean; byExtension?: boolean; newSessionId?: string }>(sid, {
            type: "clone",
            leafId: appended?.base === activeLeafId && appended.lastEntryId === entryIdsRef.current.at(-1)
              ? appended.leafId
              : activeLeafId,
          });
          // A `session_before_fork` handler said no: as pi's /clone, nothing more is said
          // (the handler tells why, if it wants to).
          if (result?.cancelled && result.byExtension) return { handled: true };
          if (result?.cancelled || !result?.newSessionId) {
            return complete({ handled: true, error: "Cannot clone an empty or unsaved session" });
          }
          const completed = complete({ handled: true, message: "Cloned current session branch" });
          onSessionForked?.(result.newSessionId);
          return completed;
        }

        case "side": {
          const error = await startSideChat(args || null);
          return complete(error ? { handled: true, error } : { handled: true, action: "openSideChat" });
        }

        default:
          return { handled: false };
      }
    } catch (e) {
      return complete({ handled: true, error: e instanceof Error ? e.message : String(e) });
    }
  }, [
    activeLeafId, addNotice, agentRunningRef, appendedLeafRef, bashRunningRef, chatInputRef, ensureNewSession, entryIdsRef, handleCompact, isCompacting,
    loadModels, loadSession, loadSlashCommands, loadTools, promoteNewSession, onOpenSettings, onSessionForked, onSessionStatsPanelOpen, sessionIdRef,
    sessionStats, setAutoCompactionEnabled, setSessionStatsOverride, slashCommandsForMcp, startSideChat, translate,
  ]);

  return { startSideChat, handleBuiltinSlashCommand };
}
