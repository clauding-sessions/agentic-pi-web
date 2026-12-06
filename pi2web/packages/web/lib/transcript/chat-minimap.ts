// The chat minimap's model (components/ChatMinimap.tsx): the turns measured from the chat, a turn's previews
// and tool count, where each turn's node sits on the rail (spread evenly up to a gap, squeezed once they no
// longer fit), which node the pointer or the reading position is at, and where a click scrolls to.

import { hasTurnRef, isHiddenCustomMessage } from "@pi2web/shared/message-display";
import { splitFinalAssistantBlocks } from "./message-display";
import type { AgentMessage, AssistantMessage, CustomMessage, TextContent, UserMessage } from "../types";

export const MAX_NODE_GAP = 50;
export const MINIMAP_PADDING = 12;
// The lock button sits at the bottom of the rail (6px inset + 30px): nodes stop
// above it so the last turn stays visible and clickable.
const MINIMAP_BOTTOM_PADDING = 36 + MINIMAP_PADDING;

export interface AssistantPreview {
  markdown: string;
  element: HTMLDivElement | null;
}

export interface TurnInfo {
  userMessage: UserMessage | CustomMessage;
  assistantPreviews: AssistantPreview[];
  scrollTop: number | null;
  /** Tool calls issued anywhere in this turn's assistant replies. */
  toolCount: number;
}

export interface NodeInfo {
  topRatio: number;
  targetTurn: TurnInfo;
  index: number;
}

export function getUserPreview(message: UserMessage | CustomMessage): string {
  if (typeof message.content === "string") return message.content.trim();
  return message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

/** Tool calls in one assistant message. A reply can both answer and call
 *  tools, so this counts blocks rather than text-less messages. */
export function countToolCalls(message: AgentMessage | Partial<AgentMessage>): number {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return 0;
  return message.content.reduce(
    (total, block) => total + (block.type === "toolCall" ? 1 : 0),
    0,
  );
}

export function getAssistantAnswerMarkdown(message: AgentMessage | Partial<AgentMessage>): string {
  if (message.role !== "assistant") return "";
  const { answerBlocks } = splitFinalAssistantBlocks(message as AssistantMessage);
  return answerBlocks
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n\n")
    .trim();
}

export function createTurnNodes(turns: TurnInfo[]): NodeInfo[] {
  return turns.map((turn, index) => ({
    topRatio: 0,
    targetTurn: turn,
    index,
  }));
}

export interface NodeLayout {
  nodes: NodeInfo[];
  gap: number;
  fillsHeight: boolean;
}

export function layoutNodes(allNodes: NodeInfo[], minimapHeight: number): NodeLayout {
  if (allNodes.length === 0) {
    return { nodes: [], gap: MAX_NODE_GAP, fillsHeight: false };
  }

  const height = Math.max(1, minimapHeight);
  const usableHeight = Math.max(0, height - MINIMAP_PADDING - MINIMAP_BOTTOM_PADDING);
  if (allNodes.length === 1) {
    return {
      nodes: [{ ...allNodes[0], topRatio: MINIMAP_PADDING / height }],
      gap: MAX_NODE_GAP,
      fillsHeight: false,
    };
  }

  const naturalGap = usableHeight / (allNodes.length - 1);
  const gap = Math.min(MAX_NODE_GAP, naturalGap);
  return {
    nodes: allNodes.map((node, index) => ({
      ...node,
      topRatio: (MINIMAP_PADDING + index * gap) / height,
    })),
    gap,
    fillsHeight: naturalGap <= MAX_NODE_GAP,
  };
}

/** What a click in the minimap goes to: a turn's prompt, one of its answers, or a heading in an answer. */
export type MinimapTarget =
  | { kind: "user" }
  | { kind: "assistant"; assistantIndex: number }
  | { kind: "heading"; assistantIndex: number; headingIndex: number };

/** Where the minimap puts what it goes to: 30% down the chat, as a reading position. */
export const MINIMAP_FOCUS_RATIO = 0.3;

/** An element's top in the scroll container's content (its scrollTop when the element is at the very top). */
function contentTop(element: Element, scrollEl: HTMLElement): number {
  return element.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop;
}

/**
 * The chat's turns, measured: each anchor (a prompt, or a hidden message that
 * opened a turn) with the answers after it. `refs` are ChatWindow's, in the
 * same order: a hidden anchor renders nothing and has none.
 */
export function measureTurns(
  messages: readonly (AgentMessage | Partial<AgentMessage>)[],
  anchors: readonly boolean[],
  refs: readonly (HTMLDivElement | null)[] | null,
  scrollEl: HTMLElement,
): TurnInfo[] {
  const turns: TurnInfo[] = [];
  let refIndex = 0;
  let currentTurn: TurnInfo | null = null;
  for (const [messageIdx, message] of messages.entries()) {
    // The streaming reply, past the rendered messages, is never an anchor.
    const isAnchor = anchors[messageIdx] === true;
    if (!isAnchor && message.role !== "assistant") continue;
    let element: HTMLDivElement | null = null;
    if (hasTurnRef(message, isAnchor)) {
      element = refs?.[refIndex] ?? null;
      refIndex++;
    }
    if (isAnchor) {
      currentTurn = {
        userMessage: message as UserMessage | CustomMessage,
        assistantPreviews: [],
        scrollTop: element ? contentTop(element, scrollEl) : null,
        toolCount: 0,
      };
      turns.push(currentTurn);
      continue;
    }
    if (!currentTurn) continue;
    // A turn a hidden message opened starts where its first reply shows.
    if (currentTurn.scrollTop === null && element && isHiddenCustomMessage(currentTurn.userMessage)) {
      currentTurn.scrollTop = contentTop(element, scrollEl);
    }
    currentTurn.toolCount += countToolCalls(message);
    const markdown = getAssistantAnswerMarkdown(message);
    if (markdown) currentTurn.assistantPreviews.push({ markdown, element });
  }
  return turns;
}

/** Whether the target's message is on the page: older history may not be paged in yet. */
export function isTargetRendered(turn: TurnInfo, target: MinimapTarget): boolean {
  if (target.kind === "user") return turn.scrollTop !== null;
  return Boolean(turn.assistantPreviews[target.assistantIndex]?.element);
}

/** The target's top in the scroll container's content, or null when it is not on the page (or the heading is gone). */
export function minimapTargetTop(turn: TurnInfo, target: MinimapTarget, scrollEl: HTMLElement): number | null {
  if (target.kind === "user") return turn.scrollTop;
  const answer = turn.assistantPreviews[target.assistantIndex]?.element;
  if (!answer) return null;
  if (target.kind === "assistant") return contentTop(answer, scrollEl);
  const heading = answer.querySelectorAll<HTMLElement>("h1, h2, h3").item(target.headingIndex);
  return heading ? contentTop(heading, scrollEl) : null;
}

/**
 * The node under the pointer, `ratio` down a rail `height` px tall. While the
 * nodes fill the rail every point has one; spread out, only a point near one does.
 */
export function nearestNodeAt(layout: NodeLayout, height: number, ratio: number): NodeInfo | null {
  const { nodes, gap, fillsHeight } = layout;
  if (nodes.length === 0 || height <= 0) return null;
  const pointerY = Math.max(0, Math.min(height, ratio * height));
  const firstNodeY = nodes[0].topRatio * height;
  const rawIndex = gap > 0 ? Math.round((pointerY - firstNodeY) / gap) : 0;
  const nearest = nodes[Math.max(0, Math.min(nodes.length - 1, rawIndex))];
  if (!fillsHeight) {
    const hitRadius = Math.max(10, gap / 2);
    if (Math.abs(pointerY - nearest.topRatio * height) > hitRadius) return null;
  }
  return nearest;
}

/** The turn being read: the measured one whose top is closest to the focus line `focusTop`. */
export function activeNodeAt(nodes: readonly NodeInfo[], focusTop: number): number | null {
  const measured = nodes.filter((node) => node.targetTurn.scrollTop !== null);
  if (measured.length === 0) return null;
  const distance = (node: NodeInfo) => Math.abs((node.targetTurn.scrollTop ?? 0) - focusTop);
  return measured.reduce((best, node) => (distance(node) < distance(best) ? node : best), measured[0]).index;
}
