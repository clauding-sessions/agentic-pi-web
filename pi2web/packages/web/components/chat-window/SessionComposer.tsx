// The chat's composer wired to its session: what the agent offers (models, reasoning levels,
// tools, slash commands, the queue) and what it may change. A subagent's or side chat's session
// has no tool switches and no side chat of its own.
import { useCallback, useMemo, type RefObject } from "react";
import type { AgentSessionController } from "@/hooks/useAgentSession";
import { modelKey, recentUserInputs, toolsEditable } from "@/lib/agent-session/chat-session-view";
import { errorMessage } from "@/lib/errors";
import { isHiddenRelation } from "@/lib/sessions/session-family";
import type { SessionInfo } from "@/lib/types";
import { ChatInput } from "@/components/ChatInput";
import type { ChatInputHandle } from "@/lib/chat-input/handle";

interface Props {
  agent: AgentSessionController;
  session: SessionInfo | null;
  chatInputRef?: RefObject<ChatInputHandle | null>;
  /** Side chats can be opened from this chat. */
  sideChats: boolean;
  /** The missing-folder banner's Fork: opens the folder picker. */
  onForkMissingCwd: () => void;
  draftKey: string | undefined;
  cwd: string | null;
  onAttachFiles: (files: File[]) => void;
  soundEnabled: boolean;
  onSoundToggle?: () => void;
  unlockAudio?: () => void;
}

export function SessionComposer({ agent, session, chatInputRef, sideChats, onForkMissingCwd, draftKey, cwd, onAttachFiles, soundEnabled, onSoundToggle, unlockAudio }: Props) {
  const { agentRunning, isNew, displayModel, messages, startSideChat, addNotice } = agent;
  const canConfigure = Boolean(session) || isNew;
  const tools = toolsEditable(session, isNew);
  const key = displayModel ? modelKey(displayModel) : null;
  const inputHistory = useMemo(() => recentUserInputs(messages), [messages]);

  // The Side chat button: its draft goes back on a refusal, as a failed send's does.
  const askInSideChat = useCallback(async (message: string) => {
    let refusal: string | null;
    try {
      refusal = await startSideChat(message);
    } catch (error) {
      refusal = errorMessage(error);
    }
    if (!refusal) return;
    chatInputRef?.current?.restoreSubmission(message);
    addNotice({ type: "error", message: refusal });
  }, [addNotice, chatInputRef, startSideChat]);

  return (
    <ChatInput
      ref={chatInputRef}
      onSend={agent.handleSend}
      onAbort={agent.handleAbort}
      onSideChat={sideChats && !isHiddenRelation(session?.relation) ? askInSideChat : undefined}
      onSteer={agentRunning ? agent.handleSteer : undefined}
      onFollowUp={agentRunning ? agent.handleFollowUp : undefined}
      onPromptWithStreamingBehavior={agentRunning ? agent.handlePromptWithStreamingBehavior : undefined}
      isStreaming={agentRunning || agent.bashRunning}
      model={displayModel}
      isAutoModelSelection={agent.isAutoModelSelection}
      modelNames={agent.modelNames}
      modelList={agent.modelList}
      modelError={agent.modelError}
      missingCwd={agent.missingCwd}
      onForkMissingCwd={agent.canForkMissingCwd ? onForkMissingCwd : undefined}
      modelScopeWarnings={agent.modelScopeWarnings}
      allModelList={agent.allModelList}
      onLoadAllModels={agent.isModelScopeActive ? agent.loadAllModels : undefined}
      onModelChange={agent.handleModelChange}
      modelSwitching={agent.modelSwitching}
      defaultModel={agent.defaultModel}
      onSetDefaultModel={agent.handleSetDefaultModel}
      onCompact={canConfigure ? agent.handleCompact : undefined}
      onAbortCompaction={agent.handleAbortCompaction}
      isCompacting={agent.isCompacting}
      compactError={agent.compactError}
      onDismissCompactError={agent.dismissCompactError}
      compactResult={agent.compactResult}
      toolPreset={agent.toolPreset}
      onToolPresetChange={tools ? agent.handleToolPresetChange : undefined}
      sandboxControl={tools ? agent.sandboxControl : undefined}
      thinkingLevel={agent.thinkingLevel}
      isAutoThinkingSelection={agent.isAutoThinkingSelection}
      onThinkingLevelChange={canConfigure ? agent.handleThinkingLevelChange : undefined}
      availableThinkingLevels={key ? (agent.modelThinkingLevels[key] ?? null) : null}
      thinkingLevelMap={key ? (agent.modelThinkingLevelMaps[key] ?? null) : null}
      savedDefaultThinkingLevel={agent.savedDefaultThinkingLevel}
      onSetDefaultThinkingLevel={canConfigure ? agent.handleSetDefaultThinkingLevel : undefined}
      retryInfo={agent.retryInfo}
      queuedMessages={agent.queuedMessages}
      inputHistory={inputHistory}
      onRecallQueue={agent.handleRecallQueue}
      slashCommands={agent.slashCommands}
      slashCommandsLoading={agent.slashCommandsLoading}
      onLoadSlashCommands={agent.loadSlashCommands}
      onGetArgumentCompletions={agent.requestArgumentCompletions}
      extensionUiOpen={Boolean(agent.extensionDialog || agent.extensionCustomUi)}
      onBuiltinCommand={agent.handleBuiltinSlashCommand}
      soundEnabled={soundEnabled}
      onSoundToggle={onSoundToggle}
      onAudioUnlock={unlockAudio}
      draftKey={draftKey}
      cwd={cwd}
      onAttachFiles={onAttachFiles}
    />
  );
}
