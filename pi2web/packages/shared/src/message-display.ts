// Display rules the browser and the server both apply: the thinking preview a
// history page carries, and which messages open a turn (the server counts the
// turns above a page with the same rule the chat groups by).
import { stripAnsi } from "./ansi.ts";
import { REMOTE_TASK_NOTIFICATION_TYPE } from "./remote-task.ts";

const THINKING_PREVIEW_SOURCE_CHARS = 4_000;

/** The thinking's first line, without the terminal escapes a model may write (#1753). */
export function getThinkingPreview(thinking: string): string {
  const head = stripAnsi(thinking.trimStart().slice(0, THINKING_PREVIEW_SOURCE_CHARS)).trimStart();
  return head.match(/^[^\r\n]{0,240}/u)?.[0].trimEnd() ?? "";
}

/**
 * pi's TUI renders a custom message only when `display` is set; `display: false`
 * is how an extension keeps a message for the model alone. The chat skips it too.
 */
export function isHiddenCustomMessage(message: { role?: string; display?: boolean }): boolean {
  return message.role === "custom" && !message.display;
}

/** The fields turn grouping reads; `stopReason` only on assistant replies. */
export interface TurnAnchorMessage {
  role?: string;
  customType?: string;
  display?: boolean;
  stopReason?: string;
}

/**
 * The turn anchors that need no context: a user message, the compaction summary,
 * a background subagent completion, pi-web's own and @tintinweb/pi-subagents',
 * and a remote task's late report (a follow-up that triggers a turn; pi-web's is steered into a parent's running
 * run, where it opens a turn as a user's steer does). getTurnAnchors() adds the extension
 * messages that started a run of their own, which only the order shows.
 */
export function isMessageGroupAnchor(message: TurnAnchorMessage): boolean {
  return message.role === "user"
    || (message.role === "custom" && !isHiddenCustomMessage(message) && (
      message.customType === "compaction"
      || message.customType === "pi-web:subagent-notification"
      || message.customType === "subagent-notification"
      || message.customType === REMOTE_TASK_NOTIFICATION_TYPE
    ));
}

/** A reply its run ended on: a later reply came from a new run. */
function endsRun(message: TurnAnchorMessage | undefined): boolean {
  return message?.role === "assistant" && (message.stopReason === "stop" || message.stopReason === "aborted");
}

function isConversationMessage(message: TurnAnchorMessage | undefined): boolean {
  return message?.role === "user" || message?.role === "assistant" || message?.role === "toolResult";
}

/**
 * Which of `messages` start a displayed turn: isMessageGroupAnchor()'s, plus
 * an extension message that started a run after the previous one had ended
 * (`sendMessage(…, { triggerTurn: true })` while idle, or a follow-up). pi
 * records no trigger flag, so the order tells it: a stretch of other messages
 * (custom messages, `!` commands) after a reply that ended its run (stop, or
 * Stop) and before the next reply. A reply cut at the output limit is
 * continued in the same run, and so is one an error ended, so their stretches
 * stay inside the turn. The stretch's last shown custom message is the
 * anchor; without one its last custom message, which shows nothing (`display:
 * false`), so the turn starts at its process details or answer. A `!` command
 * after the last shown message stays above the anchor, which is then the
 * hidden message after it: between a turn's anchor and its answer the chat
 * renders only replies and custom messages, so the command's card would be
 * gone. A stretch holding an anchor of its own is left as it is.
 *
 * `openTail`: a run is under way, so a stretch at the end opens the turn it
 * answers. The server counts turns with the same function (`countTurnsBefore()`).
 */
export function getTurnAnchors(
  messages: readonly TurnAnchorMessage[],
  options: { openTail?: boolean } = {},
): boolean[] {
  const anchors = messages.map(isMessageGroupAnchor);
  for (let start = 0; start < messages.length;) {
    if (isConversationMessage(messages[start])) {
      start += 1;
      continue;
    }
    let end = start + 1;
    while (end < messages.length && !isConversationMessage(messages[end])) end += 1;
    const next = messages[end];
    const answered = next ? next.role === "assistant" : options.openTail === true;
    if (answered && endsRun(messages[start - 1]) && !anchors.slice(start, end).includes(true)) {
      let anchor = -1;
      for (let idx = end - 1; idx >= start; idx--) {
        const message = messages[idx];
        if (message?.role !== "custom") {
          // A `!` command: a hidden message below it opens the turn, so its card stays shown.
          if (anchor !== -1) break;
          continue;
        }
        if (anchor === -1) anchor = idx;
        if (!isHiddenCustomMessage(message)) {
          anchor = idx;
          break;
        }
      }
      if (anchor !== -1) anchors[anchor] = true;
    }
    start = end;
  }
  return anchors;
}

/**
 * Whether the chat gives the message a scroll ref, which the minimap reads in
 * the same order: assistant replies and the anchors that show. A hidden anchor
 * renders nothing.
 */
export function hasTurnRef(message: TurnAnchorMessage, isAnchor: boolean): boolean {
  return message.role === "assistant" || (isAnchor && !isHiddenCustomMessage(message));
}
