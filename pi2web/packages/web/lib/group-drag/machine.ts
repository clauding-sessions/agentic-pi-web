// The state machine behind dragging a project group's header in the session tree (hooks/useGroupDrag.ts owns its
// React side). Pointer events, not HTML5 drag and drop: that never starts from a touch on iOS and gives no say over
// scrolling a virtualized list. A mouse picks the group up once it has moved DRAG_START_PX; touch and pen hold it
// LONG_PRESS_MS first, so a swipe still scrolls the list and a tap still toggles the group. The drop target comes from
// the model's rows and offsets (groupDropAt), never from the DOM, so rows the virtualizer has not mounted count as well.

import { autoScrollDelta, ghostTopFor } from "./geometry";
import { type GroupDrop, groupDropAt } from "@/lib/session-tree/layout";
import type { SidebarLayout } from "@/lib/session-tree/types";
import type { DragState, GroupDragEnvironment, GroupDragMachine, GroupDragMachineHandlers, GroupPointerDown, GroupTouchMove } from "./types";

/** A mouse drag starts once the pointer has moved this far. */
export const DRAG_START_PX = 4;
/** Touch and pen: a press held this long picks the group up. */
export const LONG_PRESS_MS = 350;
/** A finger that moves farther before that is scrolling: the press is let go. */
export const LONG_PRESS_SLOP_PX = 8;
/** How near the list's top or bottom edge a drag scrolls it. */
export const AUTO_SCROLL_EDGE: Record<SidebarLayout, number> = { desktop: 32, mobile: 48 };
/** Most pixels auto-scroll moves the list in one frame. */
export const AUTO_SCROLL_MAX_STEP = 14;
/** Room the ghost keeps from a finger or pen, which would hide it (a mouse carries it). */
export const GHOST_GAP_PX = 28;
/** Room the ghost keeps from the drop line, whatever the pointer. */
export const GHOST_LINE_GAP_PX = 8;
/** The click a release produces follows it at once; one later than this is the user's own. */
const CLICK_SUPPRESS_MS = 600;

function distance(x1: number, y1: number, x2: number, y2: number): number {
  return Math.hypot(x2 - x1, y2 - y1);
}

function sameDrop(a: GroupDrop | null, b: GroupDrop | null): boolean {
  return a === b || (a !== null && b !== null && a.anchorKey === b.anchorKey && a.position === b.position && a.lineY === b.lineY);
}

/** Laid out: not display: none itself or inside something that is (the archive view, the files tab). */
function isRendered(element: HTMLElement): boolean {
  return element.getClientRects().length > 0;
}

export function createGroupDragMachine(env: GroupDragEnvironment): GroupDragMachine {
  let current: DragState | null = null;
  const scrollElement = () => env.options().scrollRef.current;

  const publish = (drag: DragState) => {
    env.publish(drag.phase === "armed" || drag.phase === "dragging"
      ? { projectKey: drag.projectKey, phase: drag.phase, drop: drag.drop }
      : null);
  };

  const dropFor = (drag: DragState): GroupDrop | null => {
    const inner = env.options().innerRef.current;
    if (!inner) return null;
    return groupDropAt(env.blocks(), drag.projectKey, drag.clientY - inner.getBoundingClientRect().top);
  };

  // The ghost, a faded copy of the header, follows the pointer through its
  // style, not through React state. A mouse carries it as the browser
  // carries a dragged file row: held where it was picked up, under the
  // pointer. A finger or pen would hide it, so there it keeps the header's
  // column and goes just above the pointer, moved only as far as keeping
  // clear of the pointer and the drop line and inside the list's box
  // takes (ghostTopFor).
  const placeGhost = () => {
    const drag = current;
    const ghost = env.options().ghostRef.current;
    const tree = env.options().treeRef.current;
    const inner = env.options().innerRef.current;
    const scroll = scrollElement();
    if (!drag?.ghost || !ghost || !tree || !scroll) return;
    const treeBox = tree.getBoundingClientRect();
    const { width, height, grabX, grabY } = drag.ghost;
    let top: number;
    let left: number;
    if (drag.pointerType === "mouse") {
      top = drag.clientY - grabY;
      left = drag.clientX - grabX - treeBox.left;
    } else {
      const box = scroll.getBoundingClientRect();
      top = ghostTopFor({
        pointerY: drag.clientY,
        lineY: drag.drop && inner ? inner.getBoundingClientRect().top + drag.drop.lineY : null,
        ghostHeight: height,
        pointerGap: GHOST_GAP_PX,
        lineGap: GHOST_LINE_GAP_PX,
        minTop: box.top,
        maxTop: box.bottom - height,
      });
      left = drag.ghost.left;
    }
    ghost.style.top = `${top - treeBox.top}px`;
    ghost.style.left = `${left}px`;
    ghost.style.width = `${width}px`;
    ghost.style.height = `${height}px`;
  };

  const stopMotion = (drag: DragState) => {
    if (drag.timer !== null) window.clearTimeout(drag.timer);
    if (drag.frame !== null) cancelAnimationFrame(drag.frame);
    drag.timer = null;
    drag.frame = null;
    scrollElement()?.removeEventListener("scroll", onScroll);
    try {
      if (drag.element.hasPointerCapture(drag.pointerId)) drag.element.releasePointerCapture(drag.pointerId);
    } catch {
      // Already released with the pointer.
    }
  };

  /** Ends the gesture: timers, frames, capture, listeners and the view. */
  const teardown = () => {
    const drag = current;
    if (!drag) return;
    current = null;
    stopMotion(drag);
    removeListeners();
    env.publish(null);
  };

  /**
   * A picked-up group goes back without moving, but the gesture waits for
   * its release, whose click must not toggle the group. A press not picked
   * up yet just ends.
   */
  const cancel = () => {
    const drag = current;
    if (!drag) return;
    if (drag.phase !== "armed" && drag.phase !== "dragging") {
      if (drag.phase === "pending") teardown();
      return;
    }
    drag.phase = "cancelled";
    drag.drop = null;
    stopMotion(drag);
    env.publish(null);
  };

  const updateDrag = (force = false) => {
    const drag = current;
    if (!drag || drag.phase !== "dragging") return;
    const scroll = scrollElement();
    if (!scroll || !isRendered(scroll)) {
      cancel();
      return;
    }
    const drop = dropFor(drag);
    const changed = force || !sameDrop(drop, drag.drop);
    // The ghost keeps clear of the line where it is now.
    drag.drop = drop;
    placeGhost();
    if (changed) publish(drag);
  };

  function onScroll() {
    updateDrag();
  }

  // Each frame of a drag near an edge scrolls the list, up to the rows' own
  // height (not scrollHeight: nothing the drag draws may make room to scroll into).
  const autoScroll = () => {
    const drag = current;
    if (!drag || drag.phase !== "dragging") return;
    drag.frame = null;
    const scroll = scrollElement();
    if (!scroll || !isRendered(scroll)) {
      cancel();
      return;
    }
    const box = scroll.getBoundingClientRect();
    const delta = autoScrollDelta(drag.clientY, box.top, box.bottom, AUTO_SCROLL_EDGE[env.options().layout], AUTO_SCROLL_MAX_STEP);
    if (delta !== 0) {
      const contentHeight = env.options().offsets[env.options().offsets.length - 1] ?? 0;
      const next = Math.min(Math.max(0, contentHeight - scroll.clientHeight), Math.max(0, scroll.scrollTop + delta));
      if (next !== scroll.scrollTop) {
        scroll.scrollTop = next;
        drag.expectedScrollTop = scroll.scrollTop;
        updateDrag();
      }
    }
    if (current === drag && drag.phase === "dragging") drag.frame = requestAnimationFrame(autoScroll);
  };

  const startDragging = (drag: DragState) => {
    const scroll = scrollElement();
    const tree = env.options().treeRef.current;
    if (!scroll || !tree || !isRendered(scroll) || !drag.element.isConnected) {
      cancel();
      return;
    }
    drag.phase = "dragging";
    // A release outside the window still reaches the header. Touch has an implicit capture.
    if (drag.pointerType !== "touch") {
      try {
        drag.element.setPointerCapture(drag.pointerId);
      } catch {
        // The window listeners still see the pointer.
      }
    }
    const header = drag.element.getBoundingClientRect();
    drag.ghost = {
      left: header.left - tree.getBoundingClientRect().left,
      width: header.width,
      height: header.height,
      grabX: Math.min(Math.max(0, drag.startX - header.left), header.width),
      grabY: Math.min(Math.max(0, drag.startY - header.top), header.height),
    };
    drag.expectedScrollTop = scroll.scrollTop;
    scroll.addEventListener("scroll", onScroll, { passive: true });
    drag.frame = requestAnimationFrame(autoScroll);
    updateDrag(true);
  };

  const arm = () => {
    const drag = current;
    if (!drag || drag.phase !== "pending") return;
    drag.timer = null;
    drag.phase = "armed";
    drag.armX = drag.clientX;
    drag.armY = drag.clientY;
    drag.expectedScrollTop = scrollElement()?.scrollTop ?? 0;
    publish(drag);
  };

  function onPointerMove(event: PointerEvent) {
    const drag = current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    // A release outside the window before the drag took the capture: no pointerup came.
    if (drag.pointerType === "mouse" && event.buttons === 0) {
      teardown();
      return;
    }
    drag.clientX = event.clientX;
    drag.clientY = event.clientY;
    const moved = distance(drag.startX, drag.startY, event.clientX, event.clientY);
    switch (drag.phase) {
      case "pending":
        if (drag.pointerType === "mouse") {
          if (moved >= DRAG_START_PX) startDragging(drag);
        } else if (moved > LONG_PRESS_SLOP_PX) {
          // A swipe: the list scrolls as usual.
          teardown();
        }
        break;
      case "armed":
        if (distance(drag.armX, drag.armY, event.clientX, event.clientY) >= DRAG_START_PX) startDragging(drag);
        break;
      case "dragging":
        updateDrag();
        break;
    }
  }

  function onPointerUp(event: PointerEvent) {
    const drag = current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.phase === "dragging") {
      drag.clientX = event.clientX;
      drag.clientY = event.clientY;
      const drop = dropFor(drag);
      if (drop) env.options().onMove(drag.projectKey, drop.anchorKey, drop.position);
    }
    // A plain click (still pending) toggles the group; after a pick-up it must not.
    if (drag.phase !== "pending") env.suppressClickUntil(event.timeStamp + CLICK_SUPPRESS_MS);
    teardown();
  }

  function onPointerCancel(event: PointerEvent) {
    if (current && event.pointerId === current.pointerId) teardown();
  }

  // A second finger (or pointer) is not a drag.
  function onOtherPointerDown(event: PointerEvent) {
    if (current && event.pointerId !== current.pointerId) cancel();
  }

  // Escape puts a picked-up group back. In the capture phase, marked handled,
  // so the window-level Escape that stops a running agent (handleGlobalEscape)
  // leaves it alone. A press not picked up yet lets Escape through.
  function onKeyDown(event: KeyboardEvent) {
    const drag = current;
    if (!drag || event.key !== "Escape" || (drag.phase !== "armed" && drag.phase !== "dragging")) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }

  // Android's long-press menu, or a Ctrl+click: a press not picked up yet
  // ends; once picked up the menu is held back.
  function onContextMenu(event: MouseEvent) {
    const drag = current;
    if (!drag) return;
    if (drag.phase === "pending") {
      teardown();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function onBlur() {
    teardown();
  }

  function onVisibilityChange() {
    if (document.visibilityState === "hidden") teardown();
  }

  function addListeners() {
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("pointerdown", onOtherPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  function removeListeners() {
    window.removeEventListener("pointermove", onPointerMove, true);
    window.removeEventListener("pointerup", onPointerUp, true);
    window.removeEventListener("pointercancel", onPointerCancel, true);
    window.removeEventListener("pointerdown", onOtherPointerDown, true);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("contextmenu", onContextMenu, true);
    window.removeEventListener("blur", onBlur);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }

  const handlers: GroupDragMachineHandlers = {
    // Never preventDefault here: a plain click or tap must still toggle the group.
    onPointerDown(event: GroupPointerDown, projectKey: string) {
      if (!env.options().enabled || current) return;
      if (!event.isPrimary || event.button !== 0 || event.ctrlKey) return;
      // "+" and ⋯ keep their own clicks.
      if (event.target instanceof Element && event.target.closest(".session-tree-group-actions")) return;
      const element = event.currentTarget;
      const drag: DragState = {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        projectKey,
        element,
        startX: event.clientX,
        startY: event.clientY,
        armX: event.clientX,
        armY: event.clientY,
        clientX: event.clientX,
        clientY: event.clientY,
        phase: "pending",
        timer: null,
        frame: null,
        expectedScrollTop: 0,
        drop: null,
        ghost: null,
      };
      current = drag;
      addListeners();
      // Touch and pen scroll the list natively: they pick a group up with a long-press.
      if (event.pointerType !== "mouse") drag.timer = window.setTimeout(arm, LONG_PRESS_MS);
    },
    onTouchMove(event: GroupTouchMove) {
      const drag = current;
      // Before the long-press the list scrolls as usual (pointercancel ends the press).
      if (!drag || (drag.phase !== "armed" && drag.phase !== "dragging")) return;
      if (event.cancelable) {
        event.preventDefault();
        return;
      }
      // Not cancelable: Chrome sends such moves inside its touch slop too.
      // Only a list the browser really scrolled ends the drag.
      const scroll = scrollElement();
      if (scroll && scroll.scrollTop !== drag.expectedScrollTop) teardown();
    },
  };

  const pickedUp = () => (current && (current.phase === "armed" || current.phase === "dragging") ? { projectKey: current.projectKey } : null);

  return { handlers, pickedUp, cancel, teardown, updateDrag, placeGhost };
}
