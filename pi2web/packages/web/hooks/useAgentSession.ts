// A chat view's controller: one session (or a fresh composer's, once it starts) with its
// transcript, live run, stream, model and tools, and every action the view offers. Each concern
// lives in hooks/agent-session/; this composes them. Hook order is effect order: the sandbox
// read, the event stream, the lease and the mount's session read go out in that order, and
// the model list after them.
import { useCallback, useRef } from "react";
import type { AgentEndInfo, NewSessionChoices, ThinkingLevelOption } from "@/lib/agent-session/agent-session-types";
import type { ChatInputHandle } from "@/lib/chat-input/handle";
import type { DebugClientSession } from "@/lib/debug/debug-types";
import type { BlockingExtensionUiRequest } from "@/lib/extensions/extension-ui-types";
import type { TranslationParams } from "@/lib/i18n/types";
import type { SettingsSection } from "@/lib/settings/settings-navigation";
import type { ToolEntry, ToolPreset } from "@/lib/tools/tool-presets";
import type { SessionInfo, SessionTreeNode } from "@/lib/types";
import { useSessionFork } from "@/hooks/useSessionFork";
import { useSessionSandbox } from "@/hooks/useSessionSandbox";
import { useAgentEvents } from "@/hooks/agent-session/useAgentEvents";
import { useAgentEventStream } from "@/hooks/agent-session/useAgentEventStream";
import { useBashCommand } from "@/hooks/agent-session/useBashCommand";
import { useBranchNavigation } from "@/hooks/agent-session/useBranchNavigation";
import { useBuiltinSlashCommands } from "@/hooks/agent-session/useBuiltinSlashCommands";
import { useChatScroll } from "@/hooks/agent-session/useChatScroll";
import { useDebugSnapshotReader } from "@/hooks/agent-session/useDebugSnapshotReader";
import { useExtensionUi } from "@/hooks/agent-session/useExtensionUi";
import { useHistoryEdit } from "@/hooks/agent-session/useHistoryEdit";
import { useIdleMessageReads } from "@/hooks/agent-session/useIdleMessageReads";
import { useModelActions } from "@/hooks/agent-session/useModelActions";
import { useModelCatalog } from "@/hooks/agent-session/useModelCatalog";
import { useModelSelection } from "@/hooks/agent-session/useModelSelection";
import { useNewSession } from "@/hooks/agent-session/useNewSession";
import { useNotices } from "@/hooks/agent-session/useNotices";
import { usePromptDelivery } from "@/hooks/agent-session/usePromptDelivery";
import { usePromptSend } from "@/hooks/agent-session/usePromptSend";
import { useRunControls } from "@/hooks/agent-session/useRunControls";
import { useRunSettlement } from "@/hooks/agent-session/useRunSettlement";
import { useRunState } from "@/hooks/agent-session/useRunState";
import { useSessionLease } from "@/hooks/agent-session/useSessionLease";
import { useSessionLoader } from "@/hooks/agent-session/useSessionLoader";
import { useSessionMount } from "@/hooks/agent-session/useSessionMount";
import { useSessionRuntime } from "@/hooks/agent-session/useSessionRuntime";
import { useSessionTools } from "@/hooks/agent-session/useSessionTools";
import { useSessionUsage } from "@/hooks/agent-session/useSessionUsage";
import { useSessionView } from "@/hooks/agent-session/useSessionView";
import { useSlashCommands } from "@/hooks/agent-session/useSlashCommands";
import { useToolPresetChange } from "@/hooks/agent-session/useToolPresetChange";
import { useTranscriptEvents } from "@/hooks/agent-session/useTranscriptEvents";

export interface UseAgentSessionOptions {
  session: SessionInfo | null;
  sessionRunning?: boolean;
  newSessionCwd: string | null;
  newSessionDraftKey: string | null;
  /** A run ended; `aborted` when it was stopped rather than finished (pi's `agent_settled.aborted`). */
  onAgentEnd?: (end: AgentEndInfo) => void;
  /** An extension's `ctx.shutdown()` ended this session's runtime, as pi quits. Its file may remain. */
  onSessionEnded?: (sessionId: string) => void;
  /** A top-level tool call finished; the files it touched may have changed. */
  onToolEnd?: (toolName: string) => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  onSessionCreated?: (session: SessionInfo, sourceDraftKey: string) => void;
  /** A fork to open. `session` is its row when it may belong to another project (a fork into another folder). */
  onSessionForked?: (newSessionId: string, session?: SessionInfo) => void;
  /** `/side`: a side chat was forked from this session; open its tab. The
   *  prompt argument, if any, seeds the new chat's composer. */
  onSideSession?: (session: SessionInfo, prompt: string | null) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void, locked: boolean) => void;
  onSystemPromptChange?: (prompt: string | null) => void;
  onSystemToolsChange?: (tools: ToolEntry[] | null) => void;
  /** Registers an action that lazily starts the session and loads its prompt and tools. */
  onSystemInfoLoaderChange?: (loader: (() => Promise<void>) | null) => void;
  /** Registers the debug panel's reader of this page's stream and lease: it reads refs only, never a request. */
  onDebugSnapshotReaderChange?: (reader: (() => DebugClientSession) | null) => void;
  onSessionStatsPanelOpen?: () => void;
  /** Opens Settings on a section; a bare `/mcp` the built-in MCP extension owns opens Settings › MCP. */
  onOpenSettings?: (section: SettingsSection) => void;
  setToolPreset?: (preset: ToolPreset) => void;
  deferInitialScroll?: boolean;
  /** A fresh composer's model and reasoning picks to start with: the composer it replaces had them. */
  initialNewSessionChoices?: NewSessionChoices | null;
  /** A fresh composer reports its own model and reasoning picks, on mount and as they change. */
  onNewSessionChoicesChange?: (choices: NewSessionChoices) => void;
  /** The page's translator, for the notices the hook writes itself. */
  t: (key: string, params?: TranslationParams) => string;
}

export function useAgentSession(opts: UseAgentSessionOptions) {
  const {
    session, newSessionCwd, newSessionDraftKey, onAgentEnd, onSessionEnded, onToolEnd, onAttentionNeeded, onSessionCreated, onSessionForked, onSideSession,
    modelsRefreshKey, onBranchDataChange, onSystemPromptChange, onSystemToolsChange, onSystemInfoLoaderChange, onSessionStatsPanelOpen,
    onOpenSettings, onDebugSnapshotReaderChange, chatInputRef,
  } = opts;

  const isNew = session === null && newSessionCwd !== null;
  const initialChoices = isNew ? opts.initialNewSessionChoices ?? null : null;
  const sessionId = session?.id;
  const composerDraftKey = session?.id ?? newSessionDraftKey ?? undefined;
  const translateRef = useRef(opts.t);
  translateRef.current = opts.t;
  const translate = useCallback((key: string, params?: TranslationParams) => translateRef.current(key, params), []);

  const runtime = useSessionRuntime(session?.id ?? null);
  const { sessionIdRef, bashRunningRef } = runtime;
  const { sandboxControl, applyStoredSandbox, refreshSandbox, newSessionSandbox } = useSessionSandbox({ isNew, cwd: newSessionCwd ?? session?.cwd ?? null, sessionIdRef });
  const { notices, addNotice, setNoticePaused } = useNotices();
  const view = useSessionView(isNew);
  const { data, setData, loading, error, activeLeafId, setActiveLeafId, messages, setMessages, entryIds } = view;
  const run = useRunState(runtime);
  const { agentRunning, bashRunning, isCompacting } = run;
  const models = useModelSelection({ isNew, data, initialChoices, onNewSessionChoicesChange: opts.onNewSessionChoicesChange });
  const usage = useSessionUsage({ runtime, session, data, messages });
  const tools = useSessionTools({ runtime, isNew, existingSessionId: sessionId, setToolPreset: opts.setToolPreset, onSystemPromptChange, onSystemToolsChange });
  const { setSystemPrompt, loadTools } = tools;
  const extensionUi = useExtensionUi({ runtime, models, setSystemPrompt, addNotice, onAttentionNeeded, chatInputRef });
  const { extensionUiCountRef, setExtensionStatuses, setExtensionWidgets } = extensionUi;
  const stream = useAgentEventStream({ runtime, sessionId, run, extensionUiCountRef, syncLiveModel: models.syncLiveModel });

  const newSession = useNewSession({
    runtime, isNew, newSessionCwd, newSessionDraftKey, chatInputRef, onSessionCreated, onSystemInfoLoaderChange, models, tools, newSessionSandbox,
  });
  const { ensureNewSession, promoteNewSession, restoreSubmission } = newSession;
  const loader = useSessionLoader({ runtime, view, run, models, usage, tools, extensionUi, applyStoredSandbox, eventConnection: stream.eventConnection });
  const { loadSession, loadContext } = loader;
  const slash = useSlashCommands({ sessionIdRef, ensureNewSession, withSessionStartStream: stream.withSessionStartStream });
  const delivery = usePromptDelivery({ runtime, setMessages, lastReadContextRef: loader.lastReadContextRef, restoreSubmission, addNotice, translate });
  const settlement = useRunSettlement({
    runtime, run, loadSession, sessionReadSeqRef: loader.sessionReadSeqRef, loadTools, refreshSandbox, delivery,
    scheduleEventStreamClose: stream.scheduleEventStreamClose, syncLiveModel: models.syncLiveModel, usage, setSystemPrompt,
    setExtensionStatuses, setExtensionWidgets, onAgentEnd,
  });
  const { applyLoadedAgentState } = settlement;

  // A hidden page lets go of the selected session's stream once nothing in it needs the stream
  // (useSessionLease): no run, `!` command, compaction or open extension dialog.
  const eventStreamIdle = !agentRunning && !bashRunning && !isCompacting
    && extensionUi.extensionDialogs.length === 0 && extensionUi.extensionCustomUis.length === 0;
  const lease = useSessionLease({ runtime, sessionId, eventStreamIdle, stream, loadSession, applyLoadedAgentState });
  const idleReads = useIdleMessageReads({ runtime, view, loadSession, loadFlightsRef: loader.loadFlightsRef });
  const scroll = useChatScroll({
    agentRunningRef: runtime.agentRunningRef, agentRunning, messageCount: messages.length, loading, deferInitialScroll: opts.deferInitialScroll,
  });

  const handleTranscriptEvent = useTranscriptEvents({
    runtime, run, setMessages, setLiveUserEntryIds: view.setLiveUserEntryIds, delivery, idleMessageReadsRef: idleReads.idleMessageReadsRef,
    refreshContextUsage: usage.refreshContextUsage, followLiveOutput: scroll.followLiveOutput, onToolEnd,
  });
  useAgentEvents({
    runtime, stream, run, extensionUi, delivery, usage, loadSession, notifyPromptStage: settlement.notifyPromptStage, syncLiveModel: models.syncLiveModel,
    setSystemPrompt, addNotice, handleTranscriptEvent, chatInputRef, onSessionEnded, onAgentEnd,
  });

  const edit = useHistoryEdit(sessionId, chatInputRef);
  const { executeBash } = useBashCommand({
    runtime, sessionId, composerDraftKey, run, loadSession, sessionReadSeqRef: loader.sessionReadSeqRef, newSession,
    ensureEventsConnected: stream.ensureEventsConnected, idleReads, addNotice,
  });
  const { handleNavigate } = useBranchNavigation({
    runtime, tree: data?.tree, activeLeafId, setActiveLeafId, agentRunning, bashRunning, isCompacting, loadSession, loadContext, onBranchDataChange,
  });
  const send = usePromptSend({
    runtime, session, isNew, newSessionCwd, newSessionModel: models.newSessionModel, setPendingModel: models.setPendingModel, composerDraftKey,
    view, run, newSession, stream, delivery, settlement, scroll, edit, handleNavigate, executeBash, addNotice, translate,
  });
  const controls = useRunControls({ runtime, run, composerDraftKey, chatInputRef, restoreSubmission, loadSession, promoteNewSession, addNotice });
  const { forkingEntryId, setForkingEntryId, handleFork, forkIntoCwd } = useSessionFork({
    sessionIdRef, bashRunningRef, chatInputRef, addNotice, translate, onSessionForked,
  });

  useSessionMount({
    session, isNew, newSessionDraftKey, runtime, view, usage, loadSession, applyLoadedAgentState, newSession, delivery,
    liveFollowFrameRef: scroll.liveFollowFrameRef,
    bashRecoveryIdRef: settlement.bashRecoveryIdRef, cancelEventStreamGrace: stream.cancelEventStreamGrace, closeEvents: stream.closeEvents,
  });

  const catalog = useModelCatalog({ isNew, session, newSessionCwd, sessionIdRef, models, modelsRefreshKey, addNotice });
  const modelActions = useModelActions({
    isNew, session, newSessionCwd, runtime, models, ensuringNewSessionRef: newSession.ensuringNewSessionRef, loadSession, loadModels: catalog.loadModels, addNotice,
  });
  const { startSideChat, handleBuiltinSlashCommand } = useBuiltinSlashCommands({
    session, runtime, run, usage, newSession, handleCompact: controls.handleCompact, loadSession, loadTools, loadSlashCommands: slash.loadSlashCommands,
    loadModels: catalog.loadModels, slashCommandsForMcp: slash.slashCommandsForMcp,
    clone: { activeLeafId, entryIdsRef: view.entryIdsRef, appendedLeafRef: idleReads.appendedLeafRef },
    chatInputRef, onOpenSettings, onSessionStatsPanelOpen, onSessionForked, onSideSession, addNotice, translate,
  });
  const handleToolPresetChange = useToolPresetChange({
    runtime, ensuringNewSessionRef: newSession.ensuringNewSessionRef, tools, stream, extensionUi, clearSlashCommands: slash.clearSlashCommands,
    syncLiveModel: models.syncLiveModel,
  });
  useDebugSnapshotReader({ runtime, stream, lease, isCompactingRef: run.isCompactingRef, extensionUiCountRef, onDebugSnapshotReaderChange });

  const missingCwd = send.promptMissingCwd ?? catalog.modelsMissingCwd;
  const canForkMissingCwd = Boolean(missingCwd) && !isNew && Boolean(session?.id)
    && session?.relation?.kind !== "subagent" && session?.relation?.kind !== "side";
  const thinkingLevel: ThinkingLevelOption = models.displayThinkingLevel ?? "auto";
  const { editEntryId, cancelEdit } = edit;

  return {
    // State
    data, loading, error, activeLeafId, messages, activeToolResults: run.activeToolResults, toolClocks: run.toolClocks, entryIds,
    messageKeys: view.messageKeys, liveUserEntryIds: view.liveUserEntryIds, historyCursor: view.historyCursor, hasEarlierMessages: view.hasEarlierMessages,
    earlierTurnCount: view.earlierTurnCount, streamingStore: run.streamingStore,
    agentRunning, modelNames: catalog.modelNames, modelList: catalog.modelList, modelError: catalog.modelError, missingCwd, canForkMissingCwd,
    modelScopeWarnings: catalog.modelScopeWarnings, isModelScopeActive: catalog.isModelScopeActive, allModelList: catalog.allModelList,
    modelThinkingLevels: catalog.modelThinkingLevels, modelThinkingLevelMaps: catalog.modelThinkingLevelMaps, newSessionModel: models.newSessionModel,
    toolPreset: tools.toolPreset, thinkingLevel,
    sandboxControl, retryInfo: run.retryInfo, contextUsage: usage.contextUsage, systemPrompt: tools.systemPrompt, forkingEntryId,
    isCompacting, compactError: run.compactError, compactResult: run.compactResult, currentModel: models.currentModel, displayModel: models.displayModel,
    modelSwitching: models.modelSwitching, sessionStats: usage.sessionStats, autoCompactionEnabled: run.autoCompactionEnabled,
    slashCommands: slash.slashCommands, slashCommandsLoading: slash.slashCommandsLoading, queuedMessages: run.queuedMessages,
    notices, extensionDialog: extensionUi.extensionDialog, waitingExtensionDialogCount: extensionUi.waitingExtensionDialogCount,
    extensionCustomUi: extensionUi.extensionCustomUi, waitingExtensionCustomUiCount: extensionUi.waitingExtensionCustomUiCount,
    extensionStatuses: extensionUi.extensionStatuses, extensionWidgets: extensionUi.extensionWidgets,
    respondToExtensionUi: extensionUi.respondToExtensionUi, sendExtensionCustomInput: extensionUi.sendExtensionCustomInput,
    isAutoModelSelection: isNew && models.newSessionModel === null,
    isAutoThinkingSelection: isNew && models.newSessionThinkingLevel === null,
    defaultModel: models.newSessionDefaultModel,
    savedDefaultThinkingLevel: models.savedDefaultThinkingLevel,
    agentPhase: run.agentPhase,
    isNew,
    editEntryId,
    promptAnchorActive: scroll.promptAnchorActive,
    showScrollToBottom: scroll.showScrollToBottom,
    // Refs
    sessionIdRef, scrollContainerRef: scroll.scrollContainerRef,
    lastUserMsgRef: scroll.lastUserMsgRef, pendingScrollToUserRef: scroll.pendingScrollToUserRef, initialScrollDoneRef: scroll.initialScrollDoneRef,
    // Actions
    handleSend: send.handleSend, handleAbort: controls.handleAbort, startSideChat, handleFork, forkIntoCwd, handleNavigate,
    handleModelChange: modelActions.handleModelChange, handleCompact: controls.handleCompact, handleSteer: send.handleSteer,
    handleFollowUp: send.handleFollowUp, handlePromptWithStreamingBehavior: send.handlePromptWithStreamingBehavior,
    handleAbortCompaction: controls.handleAbortCompaction,
    dismissCompactError: controls.dismissCompactError,
    handleRecallQueue: controls.handleRecallQueue,
    handleBuiltinSlashCommand,
    handleEditContent: edit.handleEditContent,
    // Present only while a history edit is pending.
    cancelEdit: editEntryId ? cancelEdit : undefined,
    addNotice,
    setNoticePaused,
    handleToolPresetChange, handleThinkingLevelChange: modelActions.handleThinkingLevelChange, handleSetDefaultModel: modelActions.handleSetDefaultModel,
    handleSetDefaultThinkingLevel: modelActions.handleSetDefaultThinkingLevel, loadTools, loadSlashCommands: slash.loadSlashCommands,
    requestArgumentCompletions: slash.requestArgumentCompletions, loadAllModels: catalog.loadAllModels, setActiveLeafId, setData, setMessages, loadContext,
    scrollToBottom: scroll.scrollToBottom, scrollUserMsgToTop: scroll.scrollUserMsgToTop, scrollToMessage: scroll.scrollToMessage,
    dispatch: run.dispatch, setAgentRunning: run.setAgentRunning, setForkingEntryId,
    bashRunning, pendingBash: run.pendingBash,
    // Subscriptions
    handleAgentEventRef: stream.handleAgentEventRef,
  };
}

/** What a chat view takes from its session: its state and its actions. */
export type AgentSessionController = ReturnType<typeof useAgentSession>;
