// One session's chat: the transcript with its run status, the minimap, notices and extension
// dialogs, and the composer. The session itself is useAgentSession's; the hooks below keep the
// view (history pages, scroll position, search hits, drops, sounds) and the views in
// components/chat-window/ draw it.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useAgentSession } from "@/hooks/useAgentSession";
import { useChatDrop } from "@/hooks/useChatDrop";
import { useChatScrollRestore, usePendingScrollRestore } from "@/hooks/useChatScrollRestore";
import { useCompletionChime, useDialogChime } from "@/hooks/useCompletionChime";
import { useForkIntoFolder } from "@/hooks/useForkIntoFolder";
import { useHistoryWindow } from "@/hooks/useHistoryWindow";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { registerAbortHandler } from "@/hooks/useKeyboardShortcuts";
import { useMessageRefs } from "@/hooks/useMessageRefs";
import { usePromptAnchorSpacer } from "@/hooks/usePromptAnchorSpacer";
import { useReportSessionNumbers } from "@/hooks/useReportSessionNumbers";
import { useScrollbarVisibility } from "@/hooks/useScrollbarVisibility";
import { useSearchTargetScroll, type SearchTarget } from "@/hooks/useSearchTargetScroll";
import { useSkipOffscreenRows } from "@/hooks/useSkipOffscreenRows";
import { selectHasStreamingContent, selectIsStreaming, useStreamingSelector } from "@/hooks/useStreamingSelector";
import type { AgentEndInfo, NewSessionChoices } from "@/lib/agent-session/agent-session-types";
import { toolResultsById, type ContextUsageView } from "@/lib/agent-session/chat-session-view";
import type { ChatScrollPosition } from "@/lib/transcript/chat-scroll-position";
import type { DebugClientSession } from "@/lib/debug/debug-types";
import type { BlockingExtensionUiRequest } from "@/lib/extensions/extension-ui-types";
import type { FileLinkTarget } from "@/lib/markdown/file-links";
import type { SessionStatsInfo } from "@/lib/pi-types";
import { isHiddenRelation } from "@/lib/sessions/session-family";
import type { SettingsSection } from "@/lib/settings/settings-navigation";
import type { ToolEntry } from "@/lib/tools/tool-presets";
import type { SessionInfo, SessionTreeNode, UserMessage } from "@/lib/types";
import { getTurnAnchors, hasTurnRef } from "@pi2web/shared/message-display";
import { getUserMessageDraftImages, getUserMessageText } from "@/lib/chat-input/attachments";
import type { ChatInputHandle } from "@/lib/chat-input/handle";
import { ChatMinimap } from "./ChatMinimap";
import { DirectoryPicker } from "./DirectoryPicker";
import { ExtensionStatusBar } from "./ExtensionStatusBar";
import { ExtensionCustomPanel } from "./extension-ui/ExtensionCustomPanel";
import { ExtensionDialog } from "./extension-ui/ExtensionDialog";
import { NoticeShelf } from "./NoticeShelf";
import { QuoteSelectionPopover } from "./QuoteSelectionPopover";
import { DropOverlay } from "./chat-window/DropOverlay";
import { NewSessionHero } from "./chat-window/NewSessionHero";
import { RunStatus } from "./chat-window/RunStatus";
import { ScrollToLatestButton } from "./chat-window/ScrollToLatestButton";
import { SessionComposer } from "./chat-window/SessionComposer";
import { StreamingReply } from "./chat-window/StreamingReply";
import { Transcript } from "./chat-window/Transcript";

interface Props {
  session: SessionInfo | null;
  searchTarget?: SearchTarget | null;
  onSearchTargetHandled?: (target: { sessionId: string; entryId: string }) => void;
  initialScrollPosition?: ChatScrollPosition | null;
  onScrollPositionChange?: (sessionId: string, position: ChatScrollPosition) => void;
  sessionRunning?: boolean;
  newSessionCwd: string | null;
  newSessionDraftKey: string | null;
  /** Shown above the composer while a fresh composer is still empty: where its session starts. */
  newSessionContextBar?: ReactNode;
  /** A fresh composer's model and reasoning picks, carried from the composer it replaces. */
  initialNewSessionChoices?: NewSessionChoices | null;
  onNewSessionChoicesChange?: (choices: NewSessionChoices) => void;
  onAgentEnd?: (end: AgentEndInfo) => void;
  onSessionEnded?: (sessionId: string) => void;
  onToolEnd?: (toolName: string) => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  onSessionCreated?: (session: SessionInfo, sourceDraftKey: string) => void;
  onSessionForked?: (newSessionId: string, session?: SessionInfo) => void;
  /** A subagent's or side chat's tab beside the main chat: the page's global shortcuts stay with the main chat. */
  panel?: boolean;
  /** `/side`: a side chat was forked from this session; open its tab. */
  onSideSession?: (session: SessionInfo, prompt: string | null) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void, locked: boolean) => void;
  onSystemPromptChange?: (prompt: string | null) => void;
  onSystemToolsChange?: (tools: ToolEntry[] | null) => void;
  onSystemInfoLoaderChange?: (loader: (() => Promise<void>) | null) => void;
  /** Registers the debug panel's read-only reader of this chat's stream and lease. */
  onDebugSnapshotReaderChange?: (reader: (() => DebugClientSession) | null) => void;
  onSessionStatsChange?: (stats: SessionStatsInfo | null) => void;
  onSessionStatsPanelOpen?: () => void;
  /** Opens Settings on a section: a bare `/mcp` that pi's built-in MCP extension owns opens Settings › MCP. */
  onOpenSettings?: (section: SettingsSection) => void;
  onContextUsageChange?: (usage: ContextUsageView | null) => void;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  /** Files dropped onto the chat were written into the working directory. */
  onFilesUploaded?: () => void;
  onOpenSubagent?: (sessionId: string, label: string) => void;
  quoteSelectionEnabled?: boolean;
  initialPrompt?: string;
  onInitialPromptConsumed?: () => void;
  /** Completion sound state + controls, owned by AppShell so tasks finishing in
   *  a non-active workspace can still ring. */
  soundEnabled?: boolean;
  onSoundToggle?: () => void;
  playDoneSound?: () => void;
  unlockAudio?: () => void;
  /** Keeps the completion sound's audio running until the returned release is called. */
  holdAudio?: () => () => void;
}
const CHAT_MINIMAP_WIDTH = 36;
const CHAT_COLUMN_PADDING = 16;

export function ChatWindow({ session, searchTarget, onSearchTargetHandled, initialScrollPosition, onScrollPositionChange, sessionRunning, newSessionCwd, newSessionDraftKey, newSessionContextBar, initialNewSessionChoices, onNewSessionChoicesChange, onAgentEnd, onSessionEnded, onToolEnd, onAttentionNeeded, onSessionCreated, onSessionForked, panel = false, onSideSession, modelsRefreshKey, chatInputRef, onBranchDataChange, onSystemPromptChange, onSystemToolsChange, onSystemInfoLoaderChange, onDebugSnapshotReaderChange, onSessionStatsChange, onSessionStatsPanelOpen, onOpenSettings, onContextUsageChange, onOpenFile, onFilesUploaded, onOpenSubagent, quoteSelectionEnabled = false, initialPrompt, onInitialPromptConsumed, soundEnabled = true, onSoundToggle, playDoneSound = () => {}, unlockAudio, holdAudio }: Props) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  // A subagent's or side chat's tab makes no sound.
  const sounds = !isHiddenRelation(session?.relation);
  const chime = useCompletionChime({ enabled: sounds, sessionId: session?.id, soundEnabled, playDoneSound, onAgentEnd });
  const restore = usePendingScrollRestore(searchTarget, initialScrollPosition);

  const agent = useAgentSession({
    session, sessionRunning, newSessionCwd, newSessionDraftKey, initialNewSessionChoices, onNewSessionChoicesChange, onAgentEnd: chime.handleAgentEnd, onSessionEnded, onToolEnd, onAttentionNeeded, onSessionCreated, onSessionForked, onSideSession,
    modelsRefreshKey, chatInputRef, onBranchDataChange, onSystemPromptChange, onSystemToolsChange, onSystemInfoLoaderChange, onSessionStatsPanelOpen,
    onOpenSettings, onDebugSnapshotReaderChange, t,
    deferInitialScroll: Boolean(restore.pending),
  });
  const { loading, error, messages, entryIds, streamingStore, agentRunning, bashRunning, isNew, scrollContainerRef, handleSend, handleAbort, handleFork, addNotice } = agent;
  const sessionBusy = agentRunning || bashRunning;
  const cwd = session?.cwd ?? newSessionCwd;
  // Only whether a reply is streaming and has content yet: the chunks re-render StreamingReply alone.
  const isStreaming = useStreamingSelector(streamingStore, selectIsStreaming);
  const hasStreamingContent = useStreamingSelector(streamingStore, selectHasStreamingContent);
  const getStreamingMessage = useCallback(() => streamingStore.getState().streamingMessage, [streamingStore]);

  // While a run is under way its chime may come with the phone locked, where a suspended audio
  // context cannot start again (#1157).
  useEffect(() => {
    if (!agentRunning || !holdAudio) return;
    return holdAudio();
  }, [agentRunning, holdAudio]);
  useDialogChime(Boolean(agent.extensionDialog), sounds, chime.play);
  const forkPicker = useForkIntoFolder(agent.forkIntoCwd);
  // The new session starts with the forked message in its composer, ready to send again or change.
  const forkFromMessage = useCallback((entryId: string, message: UserMessage) => {
    void handleFork(entryId, { value: getUserMessageText(message), images: getUserMessageDraftImages(message) });
  }, [handleFork]);

  const initialPromptSentRef = useRef(false);
  useEffect(() => {
    if (loading || error || !initialPrompt || initialPromptSentRef.current) return;
    initialPromptSentRef.current = true;
    onInitialPromptConsumed?.();
    void handleSend(initialPrompt);
  }, [initialPrompt, loading, error, handleSend, onInitialPromptConsumed]);

  // The page's Esc stops this chat's run; a tab beside the main chat leaves it to the main chat.
  useEffect(() => {
    if (!panel) registerAbortHandler(sessionBusy ? handleAbort : null);
  }, [panel, sessionBusy, handleAbort]);

  const history = useHistoryWindow({
    session, sessionIdRef: agent.sessionIdRef, messageCount: messages.length, entryIds, historyCursor: agent.historyCursor,
    hasEarlierMessages: agent.hasEarlierMessages, activeLeafId: agent.activeLeafId, loadContext: agent.loadContext, scrollContainerRef,
  });
  // The transcript's rows, each a direct child: the scroll position is kept by one of them, and
  // rows far off screen skip layout.
  const rowsRef = useRef<HTMLElement | null>(null);
  const attachRows = useSkipOffscreenRows(rowsRef);
  useChatScrollRestore(restore, {
    sessionId: session?.id, loading, searchTarget, onScrollPositionChange, scrollContainerRef, rowsRef, history,
    activeLeafId: agent.activeLeafId, entryIds, scrollToBottom: agent.scrollToBottom, scrollToMessage: agent.scrollToMessage,
  });
  const search = useSearchTargetScroll({
    searchTarget, onSearchTargetHandled, loading, busy: sessionBusy, messages, entryIds, history, scrollContainerRef, scrollToMessage: agent.scrollToMessage,
  });
  useReportSessionNumbers(agent.sessionStats, agent.contextUsage, onSessionStatsChange, onContextUsageChange);
  const drop = useChatDrop({ cwd, chatInputRef, addNotice, onFilesUploaded });

  // While a run goes, an extension message that opened it anchors its turn before the reply lands.
  const openTail = agentRunning || isStreaming;
  const turnAnchors = useMemo(() => getTurnAnchors(messages, { openTail }), [messages, openTail]);
  const turnRefCount = messages.reduce((count, message, index) => count + (hasTurnRef(message, turnAnchors[index]) ? 1 : 0), 0);
  // A stable map while a reply streams (the streamed message lives in streamingStore), so the
  // memoized message views skip each chunk.
  const toolResults = useMemo(() => toolResultsById(agent.activeToolResults, messages), [agent.activeToolResults, messages]);
  const messageRefs = useMessageRefs(turnRefCount);
  const { showAtLeast } = history;
  const revealHistoryForMinimap = useCallback(() => showAtLeast(messages.length * 2), [messages.length, showAtLeast]);

  const isEmptyNew = isNew && messages.length === 0 && !isStreaming && !sessionBusy;
  useScrollbarVisibility(scrollContainerRef, Boolean(session?.id) || !isEmptyNew);
  const messageCwd = cwd ?? undefined;
  const messageContentRef = useRef<HTMLDivElement | null>(null);
  const { spacerRef: promptAnchorSpacerRef, update: updatePromptAnchor } = usePromptAnchorSpacer({
    active: agentRunning && agent.promptAnchorActive, scrollContainerRef, contentRef: messageContentRef,
    lastUserMsgRef: agent.lastUserMsgRef, messageCount: messages.length, scrollUserMsgToTop: agent.scrollUserMsgToTop,
  });
  // Each streamed chunk StreamingReply commits, and the bubble coming and going.
  useLayoutEffect(updatePromptAnchor, [isStreaming, hasStreamingContent, updatePromptAnchor]);

  if (loading) {
    return <div className="flex h-full items-center justify-center text-text-muted">{t("chat.loadingSession")}</div>;
  }
  if (error) {
    return <div className="flex h-full items-center justify-center text-red-400">{error}</div>;
  }

  const sideChats = Boolean(onSideSession) && !isHiddenRelation(session?.relation);
  const minimapGutter = isMobile ? 0 : CHAT_MINIMAP_WIDTH;
  return (
    <div
      className="chat-content relative flex h-full min-w-0 flex-col overflow-hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      onDragEnter={drop.handleDragEnter}
      onDragOver={drop.handleDragOver}
      onDragLeave={drop.handleDragLeave}
      onDrop={drop.handleDrop}
    >
      {drop.isDragOver && <DropOverlay />}

      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {/* Inside the transcript's box, not the whole column: the shelf ends above the composer
            and scrolls there instead of covering it (#1780). Toasts sit top right. */}
        <div
          style={{
            position: "absolute",
            top: 12,
            bottom: 12,
            left: 0,
            right: minimapGutter,
            zIndex: 40,
            display: "flex",
            justifyContent: "flex-end",
            alignItems: "flex-start",
            padding: `0 ${CHAT_COLUMN_PADDING}px`,
            pointerEvents: "none",
          }}
        >
          <NoticeShelf notices={agent.notices} floating onPauseChange={agent.setNoticePaused} />
        </div>
        {agent.extensionDialog && (
          <ExtensionDialog key={agent.extensionDialog.id} request={agent.extensionDialog} waitingCount={agent.waitingExtensionDialogCount} onRespond={agent.respondToExtensionUi} />
        )}
        {agent.extensionCustomUi && (
          <ExtensionCustomPanel key={agent.extensionCustomUi.id} request={agent.extensionCustomUi} waitingCount={agent.waitingExtensionCustomUiCount} onInput={agent.sendExtensionCustomInput} />
        )}
        {!isEmptyNew && <>
          <div
            ref={scrollContainerRef}
            // The message list is the one place long output has to be dragged through, so it shows
            // its scrollbar instead of hiding it behind the minimap (#788). A stable gutter keeps
            // the centred column from shifting when a short session grows past one screen.
            className="scrollbar-subtle min-w-0 flex-1 overflow-x-hidden overflow-y-auto pt-4 [scrollbar-gutter:stable]"
            style={{ visibility: restore.pending ? "hidden" : undefined }}
          >
            <div style={{ minWidth: 0, padding: `0 ${CHAT_COLUMN_PADDING}px` }}>
              <div ref={messageContentRef} style={{ width: "100%", minWidth: 0, maxWidth: "var(--chat-content-max-width, 820px)", margin: "0 auto" }}>
                <Transcript
                  agent={agent}
                  session={session}
                  isStreaming={isStreaming}
                  turnAnchors={turnAnchors}
                  toolResults={toolResults}
                  cwd={messageCwd}
                  search={search}
                  messageRefs={messageRefs}
                  visibleCount={history.visibleCount}
                  setSentinel={history.setSentinel}
                  attachRows={attachRows}
                  onFork={forkFromMessage}
                  onOpenFile={onOpenFile}
                  onOpenSubagent={onOpenSubagent}
                />
                {isStreaming && hasStreamingContent && (
                  <StreamingReply store={streamingStore} onCommit={updatePromptAnchor} toolResults={toolResults} modelNames={agent.modelNames} cwd={messageCwd} onOpenFile={onOpenFile} onOpenSubagent={onOpenSubagent} />
                )}
                <RunStatus agent={agent} hasStreamingContent={hasStreamingContent} sessionId={session?.id ?? agent.sessionIdRef.current ?? undefined} onOpenSubagent={onOpenSubagent} />
                <div ref={promptAnchorSpacerRef} aria-hidden="true" />
              </div>
            </div>
          </div>
          {isMobile || restore.pending ? null : (
            <ChatMinimap
              messages={messages}
              getStreamingMessage={getStreamingMessage}
              scrollContainer={scrollContainerRef}
              messageRefs={messageRefs}
              onRevealHistory={revealHistoryForMinimap}
              turnsBefore={agent.earlierTurnCount}
              turnAnchors={turnAnchors}
            />
          )}
        </>}
      </div>

      {quoteSelectionEnabled && (
        <QuoteSelectionPopover rootRef={messageContentRef} chatInputRef={chatInputRef} startSideChat={sideChats ? agent.startSideChat : undefined} />
      )}

      <div className="relative flex min-h-0 flex-col">
        {!isEmptyNew && (
          <ScrollToLatestButton visible={agent.showScrollToBottom && !restore.pending} right={minimapGutter} onClick={() => agent.scrollToBottom("smooth")} />
        )}
        {isEmptyNew && <NewSessionHero isMobile={isMobile} contextBar={newSessionContextBar} />}
        <SessionComposer
          agent={agent}
          session={session}
          chatInputRef={chatInputRef}
          sideChats={Boolean(onSideSession)}
          onForkMissingCwd={forkPicker.show}
          draftKey={session?.id ?? newSessionDraftKey ?? undefined}
          cwd={cwd}
          onAttachFiles={drop.onAttachFiles}
          soundEnabled={soundEnabled}
          onSoundToggle={onSoundToggle}
          unlockAudio={unlockAudio}
        />
        <ExtensionStatusBar statuses={agent.extensionStatuses} widgets={agent.extensionWidgets} onCommand={handleSend} commandsDisabled={sessionBusy} />
      </div>
      {isEmptyNew && <div className="min-h-0 flex-1" />}
      {forkPicker.open && (
        <DirectoryPicker busy={forkPicker.busy} error={forkPicker.error} onCancel={forkPicker.cancel} onSelect={(path) => void forkPicker.pick(path)} />
      )}
    </div>
  );
}
