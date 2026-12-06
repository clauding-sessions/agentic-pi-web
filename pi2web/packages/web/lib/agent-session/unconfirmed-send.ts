// A prompt whose request failed after it left the page, without the server's refusal (#1432):
// what the page keeps of it, and what a later session read says about it.
import type { AttachedImage } from "@/lib/agent-session/agent-session-types";
import { userMessageKey } from "@/lib/agent-session/prompt-recovery";
import type { AgentMessage } from "@/lib/types";

/**
 * A normal send whose prompt request failed without the server's refusal (#1432):
 * what to give back should the server turn out never to have got it.
 */
export type UnconfirmedSend = {
  runId: number;
  sid: string;
  message: string;
  images?: AttachedImage[];
  draftKey: string | undefined;
  /** A fresh composer's: the cwd's parked draft, which the next fresh composer there takes back. */
  parkedDraftKey: string | null;
  /** The view's last saved entry when the prompt was sent: the prompt can only show up after it. */
  lastEntryIdAtSend: string | null;
  /** User messages with the same text the view already had after that entry (sent before, not saved yet when read). */
  sameTextAfterSend: number;
  /** The optimistic bubble, dropped with its text's return once a read shows the prompt is not there. */
  bubble: AgentMessage;
  /** userMessageKey() of the optimistic bubble: the user message the prompt becomes. */
  key: string;
  /** A slash command: an extension command or template need not become that user message. */
  command: boolean;
};

/** The context a session read found, and the order its request started in. */
export interface ReadContext {
  sid: string;
  seq: number;
  messages: AgentMessage[];
  entryIds: string[];
}

/** The messages without that one (by identity, its last occurrence); the same array when it is absent. */
export function withoutMessage(messages: AgentMessage[], message: AgentMessage): AgentMessage[] {
  const index = messages.lastIndexOf(message);
  return index === -1 ? messages : [...messages.slice(0, index), ...messages.slice(index + 1)];
}

export function countUserMessages(messages: readonly AgentMessage[], key: string): number {
  return messages.reduce((count, message) => (
    message.role === "user" && userMessageKey(message) === key ? count + 1 : count
  ), 0);
}

/**
 * A normal send keeps its bubble while unconfirmed (#1432). Once the server is
 * idle, a session read started after that settles it: the prompt arrived only
 * if the read shows it, one more user message with its text past the view's
 * last saved entry at the send than the view already had there. Otherwise
 * the text goes back, as not received when the read ends on that entry, else
 * as unconfirmed: a read that moved on (messages the view had not saved, or
 * more than its window), failed (`reread` is null), or a command, whose prompt
 * need not become that user message.
 */
export function unconfirmedSendOutcome(pending: UnconfirmedSend, reread: ReadContext | null): "arrived" | "notReceived" | "unconfirmed" {
  // Where the read goes past the send's last entry; -1 when that entry fell out of its window.
  const start = !reread ? -1
    : pending.lastEntryIdAtSend === null ? 0
      : reread.entryIds.indexOf(pending.lastEntryIdAtSend) + 1 || -1;
  if (reread && start >= 0) {
    const sameText = countUserMessages(reread.messages.slice(start), pending.key);
    if (sameText > pending.sameTextAfterSend) return "arrived";
  }
  return reread && !pending.command && start === reread.entryIds.length ? "notReceived" : "unconfirmed";
}
