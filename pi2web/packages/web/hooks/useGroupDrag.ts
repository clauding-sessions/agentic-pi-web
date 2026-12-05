import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { createGroupDragMachine } from "@/lib/group-drag/machine";
import type { GroupDragState } from "@/lib/group-drag/types";
import { type GroupBlock, groupBlocks } from "@/lib/session-tree/layout";
import type { SidebarLayout, SidebarRow } from "@/lib/session-tree/types";
import type { ProjectMovePosition } from "@/lib/session-ui-state-shared";

// Dragging a project group's header to reorder the session tree's groups (components/SessionTree.tsx): the React side
// of the gesture. The gesture itself is lib/group-drag/machine.ts.

export interface GroupDragView extends GroupDragState {
  /** The dragged group's block while dragging, else null. */
  source: GroupBlock | null;
}

/** Stable: a header calls these from its own listeners. */
export interface GroupDragHandlers {
  onPointerDown(event: ReactPointerEvent<HTMLElement>, projectKey: string): void;
  /** From the header's non-passive touchmove listener: holds the list still while a group is picked up. */
  onTouchMove(event: TouchEvent): void;
}

export interface GroupDragOptions {
  rows: SidebarRow[];
  offsets: number[];
  layout: SidebarLayout;
  /** False while loading or without onMove: a drag under way is cancelled. */
  enabled: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  /** `.session-tree-inner`: content coordinates are relative to its top. */
  innerRef: RefObject<HTMLDivElement | null>;
  /** `.session-tree`, the ghost's positioned parent (outside the scroll box). */
  treeRef: RefObject<HTMLDivElement | null>;
  ghostRef: RefObject<HTMLDivElement | null>;
  onMove(projectKey: string, anchorKey: string, position: ProjectMovePosition): void;
}

export interface GroupDragApi {
  view: GroupDragView | null;
  handlers: GroupDragHandlers;
  /** On the scroll box: eats the click a drag's (or a long-press's) release produces. */
  onClickCapture(event: ReactMouseEvent): void;
  /** On the scroll box: a new press means the next click is the user's. */
  onPointerDownCapture(): void;
}

export function useGroupDrag(options: GroupDragOptions): GroupDragApi {
  const { rows, offsets, enabled } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const blocks = useMemo(() => groupBlocks(rows, offsets), [rows, offsets]);
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  // Event time (timeStamp) until which a click is the release's own; 0 = none.
  const suppressClickUntilRef = useRef(0);
  const [state, setState] = useState<GroupDragState | null>(null);

  const machine = useMemo(() => createGroupDragMachine({
    options: () => optionsRef.current,
    blocks: () => blocksRef.current,
    publish: setState,
    suppressClickUntil: (timeStamp) => {
      suppressClickUntilRef.current = timeStamp;
    },
  }), []);

  // New rows (a refresh, the poll, the virtual window): the dragged group may
  // be gone (archived or deleted in another window), else the target moved.
  useLayoutEffect(() => {
    const drag = machine.pickedUp();
    if (!drag) return;
    if (!rows.some((row) => row.kind === "group" && row.project.key === drag.projectKey)) machine.cancel();
    else machine.updateDrag();
  }, [rows, offsets, machine]);

  useEffect(() => {
    if (!enabled) machine.cancel();
  }, [enabled, machine]);

  const dragging = state?.phase === "dragging";
  // The ghost mounts with the drag; it gets its place before it is painted.
  useLayoutEffect(() => {
    if (dragging) machine.placeGhost();
  }, [dragging, machine]);

  useEffect(() => () => machine.teardown(), [machine]);

  const onClickCapture = useCallback((event: ReactMouseEvent) => {
    const until = suppressClickUntilRef.current;
    if (until === 0) return;
    suppressClickUntilRef.current = 0;
    if (event.timeStamp > until) return;
    event.preventDefault();
    event.stopPropagation();
  }, []);
  const onPointerDownCapture = useCallback(() => {
    suppressClickUntilRef.current = 0;
  }, []);

  const view = useMemo<GroupDragView | null>(() => {
    if (!state) return null;
    const source = state.phase === "dragging" ? blocks.find((block) => block.key === state.projectKey) ?? null : null;
    return { ...state, source };
  }, [state, blocks]);

  return { view, handlers: machine.handlers, onClickCapture, onPointerDownCapture };
}
