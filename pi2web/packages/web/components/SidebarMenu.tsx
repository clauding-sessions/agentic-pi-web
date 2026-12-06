// A sidebar menu: a popover at its opener (a bottom sheet on a phone), with a
// filter for long lists, and a question that asks before a step is taken.
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeSidebarMenu, type SidebarMenuAnchor } from "@/lib/session-sidebar/sidebar-menu-placement";
import {
  enabledItems,
  FILTER_SELECTOR,
  initialFocusTarget,
  isRendered,
  isTextEntry,
  menuBodyFocusTarget,
  menuFocusReturnTarget,
  swallowNextClickOn,
  tabLeavesSurface,
} from "@/lib/session-sidebar/sidebar-menu-focus";
import {
  findSidebarMenuShortcut,
  hasCustomMenuBody,
  type MenuAction,
  type SidebarMenuCloseReason,
  type SidebarMenuFilter,
  type SidebarMenuItem,
  SidebarMenuSurface,
} from "./SidebarMenuSurface";

/**
 * The session sidebar's popup menu: a row's ⋯ or right-click menu, a project
 * group's menu; also the project and worktree menus of the files tab and of
 * the bar above a fresh composer (components/ProjectWorktreePicker.tsx). On a
 * desktop it is a small menu placed at a point or beside a button; on a phone
 * (`sheet`) a bottom sheet over its own backdrop. Either way it is portaled to `document.body`: the mobile sidebar
 * drawer moves with `transform`, which would make a `position: fixed` menu
 * inside it fixed to the 280px drawer instead of the screen.
 *
 * What it shows and whether it is open come from the parent, which keeps
 * them above the virtualized rows so a row scrolled out of view does not
 * take its open menu with it; the menu keeps only its filter field's text.
 */

export interface SidebarMenuProps {
  open: boolean;
  anchor: SidebarMenuAnchor | null;
  /** True on a phone (≤640px): a bottom sheet with its own backdrop. */
  sheet: boolean;
  ariaLabel: string;
  /** The sheet's heading (one line, ellipsis). */
  title?: string;
  items?: SidebarMenuItem[];
  filter?: SidebarMenuFilter;
  /** A custom body (a small form) instead of `items`. */
  children?: ReactNode;
  /** The sheet's Cancel button. */
  cancelLabel: string;
  /**
   * The sheet's Cancel takes focus when the menu opens or its body changes:
   * for a question whose other answer discards something (force-removing a
   * checkout), so Enter must not give it. On a desktop the body marks its own
   * Cancel instead.
   */
  focusCancel?: boolean;
  /** Tab out of the menu reports "outside". */
  onClose: (reason: SidebarMenuCloseReason) => void;
  /**
   * Focus goes back here on close when it was inside the menu or fell to
   * `<body>`. Read when the menu opens: the parent may let go of it before
   * the menu has closed.
   */
  returnFocusTo?: HTMLElement | null;
  /** Desktop width in px. */
  width?: number;
  /**
   * The files tab's project and worktree menus on a desktop: the look of the
   * dropdowns they were on main, rows divided by lines, 11px.
   */
  classic?: boolean;
  /** Shown after the items, outside the list (a classic worktree menu's "New worktree…" form). */
  footer?: ReactNode;
  /** Focus goes into the menu again whenever this changes (a body swapped in or out). */
  focusKey?: string;
}

export function SidebarMenu({
  open,
  anchor,
  sheet,
  ariaLabel,
  title,
  items,
  filter,
  children,
  cancelLabel,
  focusCancel,
  onClose,
  returnFocusTo,
  width,
  classic = false,
  footer,
  focusKey = "",
}: SidebarMenuProps) {
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  // The one piece of state the menu keeps: its filter field's text, for one
  // opening of one body.
  const [filterQuery, setFilterQuery] = useState("");
  const filterQueryRef = useRef(filterQuery);
  filterQueryRef.current = filterQuery;
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  // The latest props for listeners attached once per opening.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const returnFocusToRef = useRef(returnFocusTo ?? null);
  returnFocusToRef.current = returnFocusTo ?? null;
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;

  useEffect(() => {
    setPortalTarget(document.body);
  }, []);

  const visible = open && portalTarget !== null && (sheet || anchor !== null);
  const custom = hasCustomMenuBody(children);
  const anchorKey = anchor ? JSON.stringify(anchor) : "";

  const activate = (item: MenuAction, shiftKey: boolean) => {
    if (item.disabled) return;
    let keepOpen = false;
    item.onSelect({ shiftKey, keepOpen: () => { keepOpen = true; } });
    if (!keepOpen) onCloseRef.current("select");
  };
  const activateRef = useRef(activate);
  activateRef.current = activate;

  // Desktop placement: measure, then place, before the browser paints.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!visible || sheet || !surface) return;
    const viewport = window.visualViewport;
    const position = () => {
      const current = anchorRef.current;
      if (!current) return;
      const rect = surface.getBoundingClientRect();
      const { left, top } = placeSidebarMenu(current, { width: rect.width, height: rect.height }, {
        left: viewport?.offsetLeft ?? 0,
        top: viewport?.offsetTop ?? 0,
        width: viewport?.width ?? window.innerWidth,
        height: viewport?.height ?? window.innerHeight,
      });
      surface.style.left = `${left}px`;
      surface.style.top = `${top}px`;
    };
    position();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
    observer?.observe(surface);
    window.addEventListener("resize", position);
    viewport?.addEventListener("resize", position);
    viewport?.addEventListener("scroll", position);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
      viewport?.removeEventListener("resize", position);
      viewport?.removeEventListener("scroll", position);
    };
  }, [visible, sheet, anchorKey, custom]);

  useEffect(() => {
    setFilterQuery("");
  }, [visible, custom]);

  // Focus moves into the menu when it opens, and again when its body is
  // swapped (the worktree menu turning into its form, or showing it below).
  // The opening takes the first marked control (a filter field); a swap hands
  // the claim to the new body's own, so a long list's filter does not keep it.
  const openedRef = useRef(false);
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!visible || !surface) {
      // Closed: the next run is an opening again.
      openedRef.current = false;
      return;
    }
    const opening = !openedRef.current;
    openedRef.current = true;
    (opening ? initialFocusTarget(surface) : menuBodyFocusTarget(surface))?.focus({ preventScroll: true });
  }, [visible, sheet, custom, focusKey]);

  // On close, focus returns to the opener unless the user put it elsewhere.
  // The opener is taken now, as the menu opens: the parent closes it by
  // dropping its state, `returnFocusTo` included, before this cleanup runs.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!visible || !surface) return;
    const opener = returnFocusToRef.current;
    return () => {
      const active = document.activeElement;
      if (active && active !== document.body && !surface.contains(active)) return;
      const target = menuFocusReturnTarget(opener);
      if (!target) return;
      target.focus({ preventScroll: true });
      // Keyboard focus on the row's main button shows its actions again
      // (:has(:focus-visible) in app/sidebar.css): the opener is back, so it
      // takes focus, as if it had never been hidden.
      if (opener && target !== opener && isRendered(opener)) opener.focus({ preventScroll: true });
    };
  }, [visible, sheet]);

  // Keys, in the capture phase on `document`: they reach the menu before any
  // bubble-phase listener, including the window-level Escape that stops a
  // running agent (hooks/useKeyboardShortcuts.ts), which skips an Escape
  // marked handled.
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const surface = surfaceRef.current;
      if (!surface || event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        // A filter with text in it is cleared first; the next Escape closes.
        const field = surface.querySelector<HTMLElement>(FILTER_SELECTOR);
        if (field && filterQueryRef.current) {
          setFilterQuery("");
          field.focus({ preventScroll: true });
          return;
        }
        onCloseRef.current("escape");
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      const inside = target !== null && surface.contains(target);
      const onPage = target === null || target === document.body || target === document.documentElement;
      if (!inside && !onPage) return;
      if (event.key === "Tab") {
        // No focus trap: Tab out of the menu closes it, and focus goes on from the opener.
        if (!inside || tabLeavesSurface(surface, target as Element, event.shiftKey)) onCloseRef.current("outside");
        return;
      }
      // The filter field keeps its letters and caret keys; Up and Down go on to the items.
      const leavesFilter = (event.key === "ArrowDown" || event.key === "ArrowUp") && target?.matches(FILTER_SELECTOR);
      if (inside && isTextEntry(target) && !leavesFilter) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        const list = enabledItems(surface);
        if (list.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const index = target ? list.indexOf(target as HTMLElement) : -1;
        let next: number;
        if (event.key === "Home") next = 0;
        else if (event.key === "End") next = list.length - 1;
        else if (event.key === "ArrowDown") next = index < 0 ? 0 : (index + 1) % list.length;
        else next = index < 0 ? list.length - 1 : (index - 1 + list.length) % list.length;
        list[next].focus({ preventScroll: false });
        return;
      }
      if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
      const item = findSidebarMenuShortcut(itemsRef.current, event.key);
      if (!item || custom) return;
      event.preventDefault();
      event.stopPropagation();
      activateRef.current(item, event.shiftKey);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [visible, custom]);

  // A press anywhere else closes a desktop menu and goes on to whatever it was
  // on (another row is selected by the same click). The sheet's backdrop
  // closes the sheet instead.
  useEffect(() => {
    if (!visible || sheet) return;
    const onPointerDown = (event: PointerEvent) => {
      const surface = surfaceRef.current;
      const target = event.target instanceof Node ? event.target : null;
      if (!surface || (target && surface.contains(target))) return;
      const opener = returnFocusToRef.current;
      if (opener && target && event.button === 0 && opener.contains(target)) swallowNextClickOn(opener);
      onCloseRef.current("outside");
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [visible, sheet]);

  if (!visible || !portalTarget) return null;

  return createPortal(
    <SidebarMenuSurface
      sheet={sheet}
      ariaLabel={ariaLabel}
      title={title}
      items={items}
      filter={filter}
      filterQuery={filterQuery}
      onFilterQueryChange={setFilterQuery}
      cancelLabel={cancelLabel}
      focusCancel={focusCancel}
      width={width}
      classic={classic}
      footer={footer}
      surfaceRef={surfaceRef}
      onActivate={(item, shiftKey) => activateRef.current(item, shiftKey)}
      onClose={(reason) => onCloseRef.current(reason)}
    >
      {children}
    </SidebarMenuSurface>,
    portalTarget,
  );
}

/**
 * A menu body that asks before deleting: a heading, what it means, and the
 * red answer. On a phone the sheet's own Cancel is the other answer, so the
 * body leaves its Cancel out there; on a desktop its Cancel takes the focus,
 * so Enter never deletes.
 */
export function SidebarMenuQuestion({
  heading,
  headingTitle,
  notes,
  confirmLabel,
  confirmDisabled = false,
  cancelLabel,
  sheet,
  onConfirm,
  onCancel,
}: {
  heading: string;
  headingTitle?: string;
  notes: string[];
  confirmLabel: string;
  confirmDisabled?: boolean;
  cancelLabel: string;
  sheet: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): ReactNode {
  return (
    <div className="sidebar-menu-question">
      <div className="sidebar-menu-header" title={headingTitle}>{heading}</div>
      {notes.map((note) => <p key={note} className="sidebar-menu-question-text">{note}</p>)}
      <div className="sidebar-menu-question-buttons">
        <button type="button" className="sidebar-menu-question-confirm" disabled={confirmDisabled} onClick={onConfirm}>
          {confirmLabel}
        </button>
        {!sheet && (
          <button type="button" className="sidebar-menu-question-cancel" data-sidebar-menu-autofocus="" onClick={onCancel}>
            {cancelLabel}
          </button>
        )}
      </div>
    </div>
  );
}
