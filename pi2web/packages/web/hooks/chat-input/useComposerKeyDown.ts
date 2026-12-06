// The composer's keys. An open menu takes the arrows, Tab, Enter and Escape first (argument
// completions, history, `/`, @, #, in that order); an IME composition keeps them; then ↑ in an
// empty composer opens the history, Escape stops a run, and the send shortcut sends, steers or
// queues a follow-up (Alt).
import { useCallback, type KeyboardEvent, type RefObject } from "react";
import type { ArgumentCompletion } from "@/hooks/chat-input/useArgumentCompletion";
import type { ComposerSubmit, ComposerSubmitProps } from "@/hooks/chat-input/useComposerSubmit";
import type { FileMention } from "@/hooks/chat-input/useFileMention";
import type { InputHistory } from "@/hooks/chat-input/useInputHistory";
import type { SessionMention } from "@/hooks/chat-input/useSessionMention";
import type { SlashPalette } from "@/hooks/chat-input/useSlashPalette";
import { useEnterSendMode } from "@/hooks/useEnterSendMode";
import type { SlashCommandInfo } from "@/lib/agent-session/agent-session-types";
import { argumentCompletionOwnsEscape, argumentCompletionSnapshotKey, getArgumentCompletionTarget, type ArgumentCompleter } from "@/lib/chat-input/argument-completion";
import { COMPOSITION_END_ENTER_GRACE_MS, cycleListIndex } from "@/lib/chat-input/composer";
import { submitsSlashCommandOnEnter } from "@/lib/chat-input/slash-commands";

interface Options {
  value: string;
  draftKeyRef: RefObject<string | undefined>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  isComposingRef: RefObject<boolean>;
  lastCompositionEndAtRef: RefObject<number>;
  isMobile: boolean;
  isStreaming: boolean;
  extensionUiOpen: boolean;
  inputHistory: string[];
  slashCommands: SlashCommandInfo[] | undefined;
  argumentCompletion: ArgumentCompletion;
  history: InputHistory;
  slash: SlashPalette;
  fileMention: FileMention;
  sessionMention: SessionMention;
  submit: ComposerSubmit;
  onGetArgumentCompletions?: ArgumentCompleter;
  onSteer?: ComposerSubmitProps["onSteer"];
  onFollowUp?: ComposerSubmitProps["onFollowUp"];
  onAbort: () => void;
}

export function useComposerKeyDown(options: Options) {
  const { value, draftKeyRef, textareaRef, isComposingRef, lastCompositionEndAtRef, isMobile, isStreaming, extensionUiOpen, inputHistory, slashCommands, onGetArgumentCompletions, onSteer, onFollowUp, onAbort } = options;
  const {
    items: argumentCompletions, index: argumentCompletionIndex, setIndex: setArgumentCompletionIndex, apply: applyArgumentCompletion,
    invalidate: invalidateArgumentCompletion, snapshotRef: argumentCompletionSnapshotRef, requestSnapshotRef: argumentCompletionRequestSnapshotRef,
    abortRef: argumentCompletionAbortRef, suppressedRef: argumentCompletionSuppressedRef,
  } = options.argumentCompletion;
  const { open: historyMenuOpen, setOpen: setHistoryMenuOpen, activeIndex: historyActiveIndex, setActiveIndex: setHistoryActiveIndex, apply: applyHistoryInput } = options.history;
  const {
    query: slashQuery, open: slashMenuOpen, setOpen: setSlashMenuOpen, activeIndex: slashActiveIndex, setActiveIndex: setSlashActiveIndex,
    commands: displayedSlashCommands, getNextIndex: getNextSlashIndex, apply: applySlashCommand,
  } = options.slash;
  const { query: atQuery, open: atMenuOpen, setOpen: setAtMenuOpen, activeIndex: atActiveIndex, setActiveIndex: setAtActiveIndex, matches: atMatches, apply: applyAtCompletion } = options.fileMention;
  const { query: hashQuery, open: hashMenuOpen, setOpen: setHashMenuOpen, activeIndex: hashActiveIndex, setActiveIndex: setHashActiveIndex, matches: hashMatches, apply: applyHashCompletion } = options.sessionMention;
  const { handleSend, sendQueued } = options.submit;
  const enterSendMode = useEnterSendMode();

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      const nativeEvent = e.nativeEvent;
      const enterKey = e.key === "Enter" && !e.shiftKey;
      const sendShortcut = isMobile || enterSendMode === "ctrlEnter"
        ? enterKey && (e.ctrlKey || e.metaKey)
        : enterKey;
      // Popup menus and the IME guard take plain Enter in either send mode on a
      // desktop keyboard. Mobile keyboards insert a line break on Enter, so they
      // keep using the send shortcut there.
      const acceptShortcut = isMobile ? sendShortcut : enterKey;
      const recentlyComposed = Date.now() - lastCompositionEndAtRef.current < COMPOSITION_END_ENTER_GRACE_MS;
      const isComposing =
        isComposingRef.current ||
        nativeEvent.isComposing ||
        nativeEvent.keyCode === 229;

      if (acceptShortcut && (isComposing || recentlyComposed)) {
        if (recentlyComposed) e.preventDefault();
        return;
      }

      if (e.key === "Escape" && !isComposing && !extensionUiOpen) {
        const textarea = textareaRef.current;
        const target = textarea && getArgumentCompletionTarget(textarea.value, textarea.selectionStart);
        const snapshot = textarea && argumentCompletionSnapshotKey(textarea.value, textarea.selectionStart, textarea.selectionEnd, draftKeyRef.current);
        const commandHasCompleter = target && onGetArgumentCompletions
          && slashCommands?.some((command) => command.name === target.commandName && command.source === "extension");
        const visibleResults = Boolean(snapshot && argumentCompletionSnapshotRef.current === snapshot && argumentCompletions.length > 0);
        const ownsArgumentCompletion = argumentCompletionOwnsEscape({
          visibleResults,
          pendingRequest: Boolean(commandHasCompleter && argumentCompletionRequestSnapshotRef.current === snapshot && argumentCompletionAbortRef.current),
          snapshot,
          suppressedSnapshot: argumentCompletionSuppressedRef.current,
        });
        if (ownsArgumentCompletion) {
          e.preventDefault();
          if (snapshot) argumentCompletionSuppressedRef.current = snapshot;
          invalidateArgumentCompletion();
          return;
        }
      }

      const textarea = textareaRef.current;
      const currentArgumentSnapshot = textarea && argumentCompletionSnapshotKey(textarea.value, textarea.selectionStart, textarea.selectionEnd, draftKeyRef.current);
      const hasCurrentArgumentResults = Boolean(currentArgumentSnapshot
        && argumentCompletionSnapshotRef.current === currentArgumentSnapshot
        && argumentCompletions.length > 0);
      if (hasCurrentArgumentResults && !extensionUiOpen && !isComposing) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const delta = e.key === "ArrowDown" ? 1 : -1;
          setArgumentCompletionIndex((index) => (index + delta + argumentCompletions.length) % argumentCompletions.length);
          return;
        }
        if ((e.key === "Tab" || acceptShortcut) && argumentCompletions[argumentCompletionIndex]) {
          e.preventDefault();
          applyArgumentCompletion(argumentCompletions[argumentCompletionIndex]);
          return;
        }
      }

      if (historyMenuOpen && !extensionUiOpen && !isComposing) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setHistoryActiveIndex((i) => Math.min(Math.max(0, inputHistory.length - 1), i + 1));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setHistoryActiveIndex((i) => Math.max(0, i - 1));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setHistoryMenuOpen(false);
          return;
        }
        if ((e.key === "Tab" || acceptShortcut) && inputHistory[historyActiveIndex]) {
          e.preventDefault();
          applyHistoryInput(inputHistory[historyActiveIndex]);
          return;
        }
      }

      if (slashMenuOpen && slashQuery !== null && !extensionUiOpen) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setSlashActiveIndex(getNextSlashIndex("down"));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setSlashActiveIndex(getNextSlashIndex("up"));
          return;
        }
        if (e.key === "ArrowRight") {
          e.preventDefault();
          setSlashActiveIndex(getNextSlashIndex("right"));
          return;
        }
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          setSlashActiveIndex(getNextSlashIndex("left"));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setSlashMenuOpen(false);
          return;
        }
        const selectedCommand = displayedSlashCommands[slashActiveIndex];
        if (e.key === "Tab" && selectedCommand) {
          e.preventDefault();
          applySlashCommand(selectedCommand);
          return;
        }
        if (acceptShortcut && selectedCommand) {
          e.preventDefault();
          if (sendShortcut && submitsSlashCommandOnEnter(value, selectedCommand, isStreaming)) {
            setSlashMenuOpen(false);
            void handleSend();
          } else {
            applySlashCommand(selectedCommand);
          }
          return;
        }
      }

      // @ file menu — skip while composing so IME candidate navigation
      // (arrows/Enter/Tab) is never intercepted.
      if (atMenuOpen && atQuery !== null && !extensionUiOpen && !isComposing) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setAtActiveIndex((i) => cycleListIndex(i, atMatches.length, 1));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setAtActiveIndex((i) => cycleListIndex(i, atMatches.length, -1));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setAtMenuOpen(false);
          return;
        }
        if ((e.key === "Tab" || acceptShortcut) && atMatches[atActiveIndex]) {
          e.preventDefault();
          applyAtCompletion(atMatches[atActiveIndex]);
          return;
        }
      }

      // # session menu — mirrors the @ file menu; skip while composing.
      if (hashMenuOpen && hashQuery !== null && !extensionUiOpen && !isComposing) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setHashActiveIndex((i) => cycleListIndex(i, hashMatches.length, 1));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setHashActiveIndex((i) => cycleListIndex(i, hashMatches.length, -1));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setHashMenuOpen(false);
          return;
        }
        if ((e.key === "Tab" || acceptShortcut) && hashMatches[hashActiveIndex]) {
          e.preventDefault();
          void applyHashCompletion(hashMatches[hashActiveIndex]);
          return;
        }
      }

      if (e.key === "ArrowUp" && !isComposing && !isStreaming && inputHistory.length > 0 && value.trim().length === 0) {
        e.preventDefault();
        setSlashMenuOpen(false);
        setAtMenuOpen(false);
        setHashMenuOpen(false);
        setHistoryActiveIndex(inputHistory.length - 1);
        setHistoryMenuOpen(true);
        return;
      }

      // Esc stops the agent when no slash/@/history menu or IME composition is active.
      if (e.key === "Escape" && !isComposing && isStreaming && onAbort) {
        e.preventDefault();
        onAbort();
        return;
      }

      if (sendShortcut) {
        e.preventDefault();
        if (isStreaming && (onSteer || onFollowUp)) {
          sendQueued((e.altKey && onFollowUp) || !onSteer ? "followup" : "steer");
        } else {
          handleSend();
        }
      }
    },
    [isMobile, enterSendMode, isStreaming, onSteer, onFollowUp, onAbort, extensionUiOpen, argumentCompletions, argumentCompletionIndex, applyArgumentCompletion, onGetArgumentCompletions, slashCommands, invalidateArgumentCompletion, slashMenuOpen, slashQuery, displayedSlashCommands, slashActiveIndex, applySlashCommand, sendQueued, handleSend, getNextSlashIndex, atMenuOpen, atQuery, atMatches, atActiveIndex, applyAtCompletion, hashMenuOpen, hashQuery, hashMatches, hashActiveIndex, applyHashCompletion, historyMenuOpen, inputHistory, historyActiveIndex, applyHistoryInput, value,
      // Refs and setters from the hooks that own them: stable, listed because they come in as values.
      draftKeyRef, textareaRef, isComposingRef, lastCompositionEndAtRef,
      argumentCompletionSnapshotRef, argumentCompletionRequestSnapshotRef, argumentCompletionAbortRef, argumentCompletionSuppressedRef,
      setArgumentCompletionIndex, setHistoryMenuOpen, setHistoryActiveIndex, setSlashMenuOpen, setSlashActiveIndex,
      setAtMenuOpen, setAtActiveIndex, setHashMenuOpen, setHashActiveIndex]
  );
  return handleKeyDown;
}
