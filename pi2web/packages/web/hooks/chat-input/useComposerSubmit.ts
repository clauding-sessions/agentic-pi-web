// Sending the draft: a message, a steer or follow-up into a running agent, a side chat, or a
// built-in command run here. A built-in locks the composer until it settles and gives the focus
// back to the textarea it took it from.
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ComposerDraft } from "@/hooks/chat-input/useComposerDraft";
import type { BuiltinSlashCommandResult } from "@/lib/agent-session/agent-session-types";
import type { AttachedImage } from "@/lib/chat-input/attachments";
import { canClearBuiltinCommandInput, canRunBuiltinSlashCommandWhileStreaming, offersBuiltinSlashCommandWhileStreaming } from "@/lib/chat-input/slash-commands";
import { holdStoredDraft } from "@/lib/chat-input/draft-store";
import { isBareMcpCommand } from "@/lib/agent-session/mcp-command";
import { withSessionReferences } from "@/lib/chat-input/session-reference-target";

export interface ComposerSubmitProps {
  onSend: (message: string, images?: AttachedImage[]) => void;
  onSteer?: (message: string, images?: AttachedImage[]) => void;
  /** Sends the draft to a new side chat instead of the running agent. */
  onSideChat?: (message: string) => void;
  onFollowUp?: (message: string, images?: AttachedImage[]) => void;
  onPromptWithStreamingBehavior?: (message: string, behavior: "steer" | "followUp", images?: AttachedImage[]) => void;
  onBuiltinCommand?: (message: string) => Promise<BuiltinSlashCommandResult>;
  onAudioUnlock?: () => void;
}

interface Options extends ComposerSubmitProps {
  draft: ComposerDraft;
  isStreaming: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Empties the draft and closes its menus once it is sent. */
  clearInput: () => void;
}

export type ComposerSubmit = ReturnType<typeof useComposerSubmit>;

export function useComposerSubmit({ draft, isStreaming, textareaRef, clearInput, onSend, onSteer, onSideChat, onFollowUp, onPromptWithStreamingBehavior, onBuiltinCommand, onAudioUnlock }: Options) {
  const { value, attachedImages, attachedImagesRef, attachedReferencesRef, valueRef, draftKeyRef } = draft;
  const [builtinCommandPending, setBuiltinCommandPending] = useState(false);
  const builtinCommandPendingRef = useRef(false);
  const builtinCommandFocusRef = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    if (builtinCommandPending) {
      const cancelRestore = (event: PointerEvent) => {
        if (event.target !== builtinCommandFocusRef.current) builtinCommandFocusRef.current = null;
      };
      document.addEventListener("pointerdown", cancelRestore, true);
      return () => document.removeEventListener("pointerdown", cancelRestore, true);
    }
    const textarea = builtinCommandFocusRef.current;
    builtinCommandFocusRef.current = null;
    // Disabling the fieldset blurs its editor. Wait for the enabling commit,
    // and leave focus alone if the command or the user moved it elsewhere.
    if (textarea?.isConnected && document.activeElement === document.body
      && !document.querySelector('[aria-modal="true"]')) {
      textarea.focus({ preventScroll: true });
    }
  }, [builtinCommandPending]);

  const runBuiltinCommand = useCallback(async (msg: string): Promise<boolean> => {
    if (attachedImages.length || !msg.startsWith("/") || !onBuiltinCommand) return false;
    if (builtinCommandPendingRef.current) return true;
    builtinCommandFocusRef.current = document.activeElement === textareaRef.current ? textareaRef.current : null;
    builtinCommandPendingRef.current = true;
    setBuiltinCommandPending(true);
    // The command stays in the composer while it runs, but it was already
    // issued: a reload meanwhile must not bring it back to be run again.
    const releaseStoredDraft = draftKeyRef.current ? holdStoredDraft(draftKeyRef.current) : null;
    try {
      const result = await onBuiltinCommand(msg);
      if (!result.handled) return false;
      if (!result.error && canClearBuiltinCommandInput(valueRef.current, attachedImagesRef.current.length, msg)) clearInput();
      return true;
    } finally {
      releaseStoredDraft?.();
      builtinCommandPendingRef.current = false;
      setBuiltinCommandPending(false);
    }
  }, [attachedImages.length, attachedImagesRef, clearInput, draftKeyRef, onBuiltinCommand, textareaRef, valueRef]);

  const handleSend = useCallback(async () => {
    const msg = value.trim();
    const references = attachedReferencesRef.current;
    if (!msg && !attachedImages.length && !references.length) return;
    onAudioUnlock?.();
    const builtinAllowed = !isStreaming || offersBuiltinSlashCommandWhileStreaming(msg);
    if (builtinAllowed && await runBuiltinCommand(msg)) return;
    // A `!` command runs beside the run, as in pi's TUI; anything else queues.
    if (isStreaming && !(msg.startsWith("!") && !attachedImages.length)) return;
    clearInput();
    // The chips become `[title](#session:id)` tokens at the end of the message,
    // the one form the server expands (lib/session-reference.ts).
    onSend(withSessionReferences(msg, references), attachedImages.length ? attachedImages : undefined);
  }, [value, attachedImages, attachedReferencesRef, isStreaming, runBuiltinCommand, onSend, clearInput, onAudioUnlock]);

  const sendToSideChat = useCallback(() => {
    const text = value.trim();
    if (!text || attachedImages.length || !onSideChat) return;
    clearInput();
    onSideChat(withSessionReferences(text, attachedReferencesRef.current));
  }, [value, attachedImages, attachedReferencesRef, onSideChat, clearInput]);

  const sendQueued = useCallback((mode: "steer" | "followup") => {
    const text = value.trim();
    // A steer or follow-up carries the chips too: clearInput() drops them.
    const msg = withSessionReferences(text, attachedReferencesRef.current);
    if (!msg && !attachedImages.length) return;
    if (text.startsWith("!") && !attachedImages.length) {
      // A shell command is never steered into the run as text.
      void handleSend();
      return;
    }
    onAudioUnlock?.();
    const images = attachedImages.length ? attachedImages : undefined;
    const queue = () => {
      const streamingBehavior = mode === "steer" ? "steer" : "followUp";
      if (msg.startsWith("/") && onPromptWithStreamingBehavior) {
        clearInput();
        onPromptWithStreamingBehavior(msg, streamingBehavior, images);
        return;
      }
      clearInput();
      if (mode === "steer" && onSteer) {
        onSteer(msg, images);
      } else if (mode === "followup" && onFollowUp) {
        onFollowUp(msg, images);
      }
    };
    if (!attachedImages.length && onBuiltinCommand && canRunBuiltinSlashCommandWhileStreaming(msg)) {
      void runBuiltinCommand(msg);
      return;
    }
    if (!attachedImages.length && onBuiltinCommand && isBareMcpCommand(msg)) {
      // Settings › MCP opens when pi's built-in MCP extension owns /mcp; another
      // extension's /mcp is queued as before. The composer is disabled meanwhile.
      void runBuiltinCommand(msg).then((handled) => {
        if (!handled) queue();
      }, () => queue());
      return;
    }
    queue();
  }, [value, attachedImages, attachedReferencesRef, onBuiltinCommand, onPromptWithStreamingBehavior, onSteer, onFollowUp, clearInput, onAudioUnlock, runBuiltinCommand, handleSend]);

  return { builtinCommandPending, handleSend, sendToSideChat, sendQueued };
}
