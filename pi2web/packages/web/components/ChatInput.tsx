// The chat composer: the draft's textarea with its menus (history, `/` commands and their
// argument completions, @ files, # sessions), the banners above it, and the controls row under
// it. Its state and behavior live in hooks/chat-input/, its parts in components/chat-input/.
import { forwardRef, memo, useCallback, useRef } from "react";
import { ArgumentCompletionMenu, SlashCommandMenu } from "@/components/chat-input/CommandPalette";
import { ComposerRow } from "@/components/chat-input/ComposerRow";
import { ControlsBar, type SessionControlProps } from "@/components/chat-input/ControlsBar";
import { ImageAttachments, SessionReferenceChips } from "@/components/chat-input/DraftAttachments";
import { HistoryMenu } from "@/components/chat-input/HistoryMenu";
import { FileMentionMenu, SessionMentionMenu } from "@/components/chat-input/MentionMenus";
import { ImageSupportWarning, MissingCwdBanner, ModelErrorBanner, ModelScopeWarningBanner } from "@/components/chat-input/NoticeBanners";
import { CompactErrorBanner, CompactResultBanner, QueuedMessagesBox, RetryBanner } from "@/components/chat-input/RunBanners";
import { useArgumentCompletion } from "@/hooks/chat-input/useArgumentCompletion";
import { useComposerControls } from "@/hooks/chat-input/useComposerControls";
import { useComposerDraft } from "@/hooks/chat-input/useComposerDraft";
import { useComposerHandle } from "@/hooks/chat-input/useComposerHandle";
import { useComposerInput } from "@/hooks/chat-input/useComposerInput";
import { useComposerSubmit, type ComposerSubmitProps } from "@/hooks/chat-input/useComposerSubmit";
import { useComposerTextarea } from "@/hooks/chat-input/useComposerTextarea";
import { useFileMention } from "@/hooks/chat-input/useFileMention";
import { useInputHistory } from "@/hooks/chat-input/useInputHistory";
import { useSessionMention } from "@/hooks/chat-input/useSessionMention";
import { useSlashPalette } from "@/hooks/chat-input/useSlashPalette";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { CompactResultInfo, QueuedMessages, SlashCommandInfo } from "@/lib/agent-session/agent-session-types";
import type { ArgumentCompleter } from "@/lib/chat-input/argument-completion";
import { stacksComposerLayout } from "@/lib/chat-input/composer";
import type { ChatInputHandle } from "@/lib/chat-input/handle";

interface Props extends ComposerSubmitProps, SessionControlProps {
  isStreaming: boolean;
  /** Text-only composer without the session controls or outer spacing. */
  compact?: boolean;
  /** The session's folder, when it no longer exists (moved or renamed): said instead of a model error (#1422). */
  missingCwd?: string | null;
  /** Fork the session into another folder: offered while `missingCwd` is shown and the session can be forked. */
  onForkMissingCwd?: () => void;
  /** Diagnostics from resolving `enabledModels`, e.g. a pattern that matched nothing. */
  modelScopeWarnings?: string[];
  compactError?: string | null;
  onDismissCompactError?: () => void;
  compactResult?: CompactResultInfo | null;
  retryInfo?: { attempt: number; maxAttempts: number; errorMessage?: string } | null;
  queuedMessages?: QueuedMessages | null;
  inputHistory?: string[];
  onRecallQueue?: () => void;
  slashCommands?: SlashCommandInfo[];
  slashCommandsLoading?: boolean;
  /**
   * An extension's dialog or panel is open over the chat. Its layer sits under the composer's
   * menus, so the history, `/` and `@` menus hide meanwhile and come back once it closes: typing
   * `/` in a fresh composer is what shows a dialog session_start asks (#1678).
   */
  extensionUiOpen?: boolean;
  onLoadSlashCommands?: () => Promise<SlashCommandInfo[]> | SlashCommandInfo[];
  onGetArgumentCompletions?: ArgumentCompleter;
  draftKey?: string;
  /** Session working directory — enables the @ file autocomplete menu */
  cwd?: string | null;
  /** Files picked with the attach button, handled like files dropped onto the chat. Without it the button takes images only. */
  onAttachFiles?: (files: File[]) => void;
}

export const ChatInput = memo(forwardRef<ChatInputHandle, Props>(function ChatInput(props, ref) {
  const {
    onSend, onAbort, onSteer, onSideChat, onFollowUp, onPromptWithStreamingBehavior, onBuiltinCommand, onAudioUnlock,
    isStreaming, model, modelList, modelError, missingCwd, onForkMissingCwd, modelScopeWarnings,
    isCompacting, compactError, onDismissCompactError, compactResult,
    retryInfo, queuedMessages, inputHistory = [], onRecallQueue,
    slashCommands, slashCommandsLoading, onLoadSlashCommands, onGetArgumentCompletions,
    extensionUiOpen = false,
    draftKey,
    cwd,
    onAttachFiles,
    compact = false,
  } = props;
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isComposingRef = useRef(false);
  // Bound below, once the menus it closes exist; the draft's key switch calls it.
  const resetMenusRef = useRef<() => void>(() => {});

  // The order of these hooks is the order of their effects: the draft is stored, then swapped
  // for another key's, before the argument completion asks for the new draft's completions.
  const draft = useComposerDraft({ draftKey, compact, onAttachFiles, textareaRef, resetMenusRef });
  const { value, setValue, attachedImages, attachedReferences } = draft;
  useComposerTextarea(textareaRef, value);
  const argumentCompletion = useArgumentCompletion({
    value, setValue, draftKey, draftKeyRef: draft.draftKeyRef, textareaRef, isComposingRef, slashCommands, extensionUiOpen, onGetArgumentCompletions,
  });
  const fileMention = useFileMention(cwd, textareaRef, extensionUiOpen);
  const sessionMention = useSessionMention({ draft, cwd, textareaRef, extensionUiOpen });
  const { setQuery: setAtQuery } = fileMention;
  const { setQuery: setHashQuery } = sessionMention;
  const closeMentions = useCallback(() => {
    setAtQuery(null);
    setHashQuery(null);
  }, [setAtQuery, setHashQuery]);
  const history = useInputHistory({ inputHistory, extensionUiOpen, textareaRef, setValue, closeMentions });
  const slash = useSlashPalette({ value, setValue, textareaRef, compact, isStreaming, cwd, extensionUiOpen, slashCommands, onLoadSlashCommands });

  const { reset: resetArgumentCompletion } = argumentCompletion;
  const { setOpen: setHistoryMenuOpen } = history;
  const { clear: clearDraftState } = draft;
  resetMenusRef.current = () => {
    resetArgumentCompletion();
    closeMentions();
    setHistoryMenuOpen(false);
  };
  const clearInput = useCallback(() => {
    resetArgumentCompletion();
    closeMentions();
    setHistoryMenuOpen(false);
    clearDraftState();
  }, [clearDraftState, closeMentions, resetArgumentCompletion, setHistoryMenuOpen]);

  const submit = useComposerSubmit({
    draft, isStreaming, textareaRef, clearInput,
    onSend, onSteer, onSideChat, onFollowUp, onPromptWithStreamingBehavior, onBuiltinCommand, onAudioUnlock,
  });
  const input = useComposerInput({
    draft, compact, textareaRef, isComposingRef, isMobile, isStreaming, extensionUiOpen, inputHistory, slashCommands,
    argumentCompletion, history, slash, fileMention, sessionMention, submit,
    onGetArgumentCompletions, onSteer, onFollowUp, onAbort,
  });
  const controls = useComposerControls(isStreaming, isMobile);
  useComposerHandle(ref, { draft, textareaRef, closeMentions, setHistoryMenuOpen, addSessionReference: sessionMention.addSessionReference });

  const trimmedValue = value.trimStart();
  const bashMode = attachedImages.length === 0 && attachedReferences.length === 0 && trimmedValue.startsWith("!");
  const bashExcluded = bashMode && trimmedValue.startsWith("!!");
  const stackedComposer = stacksComposerLayout(compact, isMobile, isStreaming);
  const { builtinCommandPending } = submit;

  return (
    <fieldset
      disabled={builtinCommandPending}
      aria-busy={builtinCommandPending}
      className={compact ? undefined : "chat-input-shell"}
      style={{
        // Never taller than the chat: a short window shrinks the queue first (#1428).
        ...(compact ? { flexShrink: 0 } : { display: "flex", flexDirection: "column", minHeight: 0 }),
        minWidth: 0,
        margin: 0,
        border: 0,
        background: "transparent",
        padding: compact ? 0 : "0 16px 8px",
        paddingRight: compact ? 0 : isMobile ? 16 : 52, // desktop: 16px base + 36px for ChatMinimap alignment
        opacity: builtinCommandPending ? 0.5 : 1,
        transition: "opacity 0.15s",
      }}
    >
      {/* Hidden file input. No `capture`: phones still offer the photo library and camera. */}
      {!compact && <input
        ref={fileInputRef}
        type="file"
        accept={onAttachFiles ? undefined : "image/*"}
        multiple
        style={{ display: "none" }}
        onChange={draft.handleFilePick}
      />}
      <div className={compact ? undefined : "pw-composer"} data-streaming={isStreaming ? "" : undefined} data-bash={bashMode ? "" : undefined} style={{ ...(compact ? undefined : { display: "flex", flexDirection: "column", minHeight: 0, width: "100%" }), maxWidth: "var(--chat-content-max-width, 820px)", margin: "0 auto" }}>
        <MissingCwdBanner cwd={missingCwd} onFork={onForkMissingCwd} />
        <ModelErrorBanner error={modelError} />
        <ModelScopeWarningBanner warnings={modelScopeWarnings} />
        <ImageSupportWarning imageCount={attachedImages.length} model={model} modelList={modelList} />
        {/* Queued steering / follow-up messages (delivered by pi on upcoming turns) */}
        <QueuedMessagesBox queuedMessages={queuedMessages} onRecallQueue={onRecallQueue} />
        {/* Retry banner */}
        <RetryBanner retryInfo={retryInfo} />
        <CompactResultBanner compactResult={compactResult} />
        <CompactErrorBanner compactError={compactError} onDismiss={onDismissCompactError} />
        {/* Quoted sessions: chips beside the attachments, removed with the × */}
        {attachedReferences.length > 0 && <SessionReferenceChips references={attachedReferences} onRemove={draft.removeSessionReference} />}
        {/* Image previews */}
        {attachedImages.length > 0 && <ImageAttachments images={attachedImages} onRemove={draft.removeImage} />}

        {/* Main input */}
        <div style={{ position: "relative", minWidth: 0 }}>
          {history.open && !extensionUiOpen && inputHistory.length > 0 && <HistoryMenu history={history} inputHistory={inputHistory} />}
          {argumentCompletion.visible && !extensionUiOpen && <ArgumentCompletionMenu completion={argumentCompletion} slashCountLabel={slash.countLabel} />}
          {slash.open && slash.query !== null && !extensionUiOpen && <SlashCommandMenu slash={slash} loading={slashCommandsLoading} />}
          {fileMention.open && fileMention.query !== null && !extensionUiOpen && <FileMentionMenu mention={fileMention} />}
          {sessionMention.open && sessionMention.query !== null && !extensionUiOpen && <SessionMentionMenu mention={sessionMention} />}
          <ComposerRow
            textareaRef={textareaRef}
            input={input}
            draft={draft}
            submit={submit}
            compact={compact}
            stacked={stackedComposer}
            bashMode={bashMode}
            isStreaming={isStreaming}
            isCompacting={isCompacting}
            isMobile={isMobile}
            onSideChat={onSideChat}
            onSteer={onSteer}
            onFollowUp={onFollowUp}
          />
        </div>

        {/* Bash mode status label */}
        {bashMode && (
          <div className="text-xs px-2 py-1" style={{ color: bashExcluded ? "var(--text-muted)" : "var(--accent)", marginTop: 4 }}>
             {t("chat.shell")} · {bashExcluded ? t("chat.outputLocal") : t("chat.outputModel")}
          </div>
        )}

        {/* Bottom bar: left | center (context) | right */}
        {!compact && (
          <ControlsBar
            settings={props}
            controls={controls}
            isStreaming={isStreaming}
            isMobile={isMobile}
            hasImages={attachedImages.length > 0}
            onAttach={() => fileInputRef.current?.click()}
          />
        )}
      </div>
    </fieldset>
  );
}));
