// Where focus goes in a sidebar menu: into it when it opens, along its items,
// out of it on Tab, and back to the opener when it closes. The menu marks its
// parts with data attributes; these helpers only read the DOM.

const ITEM_SELECTOR = "[data-sidebar-menu-item]";
export const FILTER_SELECTOR = "[data-sidebar-menu-filter]";
/** The control that takes focus when the menu or its body shows (the filter, a confirmation's Cancel, the sheet's for `focusCancel`). */
const AUTOFOCUS_SELECTOR = "[data-sidebar-menu-autofocus]";
const FOCUSABLE_SELECTOR = "button, input, textarea, select, a[href], [tabindex]";
/** A row of the session tree (components/SessionTree.tsx), where most openers sit. */
const ROW_SELECTOR = "[data-row-key]";

/** A field the keys belong to: arrows move its caret, letters are typed into it. */
export function isTextEntry(element: Element | null): boolean {
  if (!element) return false;
  if ((element as HTMLElement).isContentEditable) return true;
  const tag = element.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  const type = ((element as HTMLInputElement).type || "text").toLowerCase();
  return !["button", "checkbox", "radio", "range", "reset", "submit", "image", "color", "file"].includes(type);
}

/** Laid out: not display: none itself or inside something that is. Only such an element takes focus. */
export function isRendered(element: HTMLElement): boolean {
  return element.getClientRects().length > 0;
}

function isFocusable(element: HTMLElement): boolean {
  if ((element as HTMLButtonElement).disabled) return false;
  if (element.getAttribute("aria-disabled") === "true") return false;
  return isRendered(element);
}

/**
 * Where focus goes back to when a menu closes: its opener, while it is on the
 * page and rendered. A tree row's ⋯ (a group's + and ⋯ too) shows only while
 * the row is hovered, selected, holds keyboard focus or has its menu open, so
 * once the menu has closed it can be display: none, and focus() on it would
 * do nothing: focus would fall to `<body>`. The first control of the opener's
 * row that can take focus (its main button, a group's toggle) does instead.
 */
export function menuFocusReturnTarget(opener: HTMLElement | null): HTMLElement | null {
  if (!opener || !opener.isConnected) return null;
  if (isRendered(opener)) return opener;
  const row = opener.closest(ROW_SELECTOR);
  if (!row) return null;
  for (const control of Array.from(row.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))) {
    if (control.tabIndex >= 0 && isFocusable(control)) return control;
  }
  return null;
}

export function enabledItems(surface: HTMLElement): HTMLElement[] {
  return Array.from(surface.querySelectorAll<HTMLElement>(ITEM_SELECTOR)).filter(isFocusable);
}

/**
 * What focus goes to when the menu opens: a control marked to take it (a
 * filter field, a confirmation's Cancel), else the first enabled item, else
 * the custom body's first control.
 */
export function initialFocusTarget(surface: HTMLElement): HTMLElement | null {
  const marked = Array.from(surface.querySelectorAll<HTMLElement>(AUTOFOCUS_SELECTOR)).find(isFocusable);
  if (marked) return marked;
  const items = enabledItems(surface);
  if (items.length > 0) return items[0];
  const controls = Array.from(surface.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((element) => element.tabIndex >= 0 && isFocusable(element));
  return controls[0] ?? null;
}

/**
 * What focus goes to when the menu's body is swapped while it stays open (the
 * worktree menu's "New worktree…" form under, or in place of, its list): the
 * new body's marked control, not the list's filter field above it — first in
 * the page, it took the focus when the menu opened and would keep it. Back to
 * the list nothing else is marked, so the filter takes it again.
 */
export function menuBodyFocusTarget(surface: HTMLElement): HTMLElement | null {
  const marked = Array.from(surface.querySelectorAll<HTMLElement>(AUTOFOCUS_SELECTOR))
    .filter((element) => !element.matches(FILTER_SELECTOR) && isFocusable(element));
  return marked[0] ?? initialFocusTarget(surface);
}

/**
 * Whether Tab (or Shift+Tab) from `active` takes focus out of the menu: no
 * tabbable element of the menu follows it (precedes it). Items themselves are
 * not tabbable (arrows move between them), so Tab from an item leaves a plain
 * menu, while a form inside one (or the sheet's Cancel) keeps its own order.
 */
export function tabLeavesSurface(surface: HTMLElement, active: Element, backwards: boolean): boolean {
  const tabbables = Array.from(surface.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((element) => element !== active && element.tabIndex >= 0 && isFocusable(element));
  const direction = backwards ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  return !tabbables.some((element) => (active.compareDocumentPosition(element) & direction) !== 0);
}

/**
 * The opener was pressed while its menu was open: that press closed the menu,
 * and its click must not open it again. Without this a second click on ⋯
 * would close and reopen the menu instead of closing it.
 */
export function swallowNextClickOn(element: HTMLElement): void {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  if (!view) return;
  let timer = 0;
  const stop = () => {
    doc.removeEventListener("click", onClick, true);
    view.clearTimeout(timer);
  };
  function onClick(event: MouseEvent) {
    stop();
    if (!(event.target instanceof Node) || !element.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
  }
  doc.addEventListener("click", onClick, true);
  timer = view.setTimeout(stop, 1000);
}
