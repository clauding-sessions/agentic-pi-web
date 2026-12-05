// The types of a group drag (lib/group-drag/machine.ts): its internal state, what the view sees, and what the
// machine needs from its host.

import type { GroupBlock, GroupDrop } from "@/lib/session-tree/layout";
import type { SidebarLayout } from "@/lib/session-tree/types";
import type { ProjectMovePosition } from "@/lib/session-ui-state-shared";

export type DragPhase = "pending" | "armed" | "dragging" | "cancelled";

export interface DragState {
  pointerId: number;
  pointerType: string;
  projectKey: string;
  /** The header row: it holds a mouse or pen's pointer capture, and the ghost is a copy of it. */
  element: HTMLElement;
  startX: number;
  startY: number;
  /** Where a long-press picked the group up; the drag starts DRAG_START_PX from there. */
  armX: number;
  armY: number;
  clientX: number;
  clientY: number;
  phase: DragPhase;
  timer: number | null;
  frame: number | null;
  /** The list's scrollTop as the drag left it: any other value means the browser scrolled it. */
  expectedScrollTop: number;
  drop: GroupDrop | null;
  /** The header's box in the tree, and where in it the pointer picked it up. */
  ghost: { left: number; width: number; height: number; grabX: number; grabY: number } | null;
}

/** What the view shows of a gesture: set only when the phase or the drop target changes. */
export interface GroupDragState {
  projectKey: string;
  /** "armed": a long-press picked the group up; "dragging": it follows the pointer. */
  phase: "armed" | "dragging";
  drop: GroupDrop | null;
}

/** The elements and settings a gesture reads, current at each step. */
export interface GroupDragMachineOptions {
  offsets: number[];
  layout: SidebarLayout;
  enabled: boolean;
  scrollRef: { readonly current: HTMLDivElement | null };
  /** `.session-tree-inner`: content coordinates are relative to its top. */
  innerRef: { readonly current: HTMLDivElement | null };
  /** `.session-tree`, the ghost's positioned parent (outside the scroll box). */
  treeRef: { readonly current: HTMLDivElement | null };
  ghostRef: { readonly current: HTMLDivElement | null };
  onMove(projectKey: string, anchorKey: string, position: ProjectMovePosition): void;
}

export interface GroupDragEnvironment {
  options(): GroupDragMachineOptions;
  /** The groups' blocks for the rows as laid out now. */
  blocks(): GroupBlock[];
  publish(state: GroupDragState | null): void;
  /** The click a release produces up to this event time is the gesture's own. */
  suppressClickUntil(timeStamp: number): void;
}

/** The parts of a header's pointerdown the machine reads. */
export interface GroupPointerDown {
  pointerId: number;
  pointerType: string;
  isPrimary: boolean;
  button: number;
  ctrlKey: boolean;
  clientX: number;
  clientY: number;
  target: EventTarget | null;
  currentTarget: HTMLElement;
}

/** The parts of a header's touchmove the machine reads. */
export interface GroupTouchMove {
  cancelable: boolean;
  preventDefault(): void;
}

export interface GroupDragMachineHandlers {
  onPointerDown(event: GroupPointerDown, projectKey: string): void;
  onTouchMove(event: GroupTouchMove): void;
}

export interface GroupDragMachine {
  handlers: GroupDragMachineHandlers;
  /** The gesture under way that has picked its group up, or null. */
  pickedUp(): { projectKey: string } | null;
  cancel(): void;
  teardown(): void;
  updateDrag(force?: boolean): void;
  placeGhost(): void;
}
