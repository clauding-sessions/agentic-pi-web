// Where the sidebar's popup menu (components/SidebarMenu.tsx) opens on a desktop: at a point or beside a button,
// kept inside the visible viewport.

/** What a menu opens from: a point (a right-click), or a button's rect with the edge it lines up with. */
export type SidebarMenuAnchor =
  | { kind: "point"; x: number; y: number }
  | { kind: "rect"; rect: { left: number; top: number; right: number; bottom: number }; align: "start" | "end" };

/** A menu opening beside `element`, lined up with its left (`start`) or right (`end`) edge. */
export function elementMenuAnchor(element: Element, align: "start" | "end"): SidebarMenuAnchor {
  const rect = element.getBoundingClientRect();
  return { kind: "rect", rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }, align };
}

export interface SidebarMenuViewport {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Distance the menu keeps from the edges of the visible viewport. */
const MENU_MARGIN = 8;
/** Gap between a button and the menu it opened. */
const ANCHOR_GAP = 4;

/**
 * Where a desktop menu of `size` goes, in viewport coordinates. A point (a
 * right-click) opens the menu at the pointer, to its left or above it when it
 * does not fit, like a native context menu. A button's rect opens it below,
 * lined up with the button's left (`start`) or right (`end`) edge, and above
 * the button when there is no room below but there is above. Whatever is left
 * over is clamped into the viewport, `MENU_MARGIN` from its edges.
 */
export function placeSidebarMenu(
  anchor: SidebarMenuAnchor,
  size: { width: number; height: number },
  viewport: SidebarMenuViewport,
  margin = MENU_MARGIN,
): { left: number; top: number } {
  const minLeft = viewport.left + margin;
  const minTop = viewport.top + margin;
  const maxRight = viewport.left + viewport.width - margin;
  const maxBottom = viewport.top + viewport.height - margin;
  let left: number;
  let top: number;
  if (anchor.kind === "point") {
    left = anchor.x + size.width > maxRight && anchor.x - size.width >= minLeft ? anchor.x - size.width : anchor.x;
    top = anchor.y + size.height > maxBottom && anchor.y - size.height >= minTop ? anchor.y - size.height : anchor.y;
  } else {
    const { rect } = anchor;
    left = anchor.align === "end" ? rect.right - size.width : rect.left;
    const below = rect.bottom + ANCHOR_GAP;
    const above = rect.top - ANCHOR_GAP - size.height;
    top = below + size.height > maxBottom && above >= minTop ? above : below;
  }
  return {
    left: Math.max(minLeft, Math.min(left, maxRight - size.width)),
    top: Math.max(minTop, Math.min(top, maxBottom - size.height)),
  };
}
