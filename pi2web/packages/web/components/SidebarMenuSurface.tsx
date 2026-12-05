// A sidebar menu's items and the surface that shows them: the item kinds, their
// shortcuts and filter, and a list that keeps its events from reaching the row below.
import {
  Children,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
} from "react";
import { CheckIcon } from "./SidebarIcons";

/** What an item's `onSelect` is told about the activation. */
export interface SidebarMenuSelectEvent {
  /** Shift was held (click, Enter or the item's shortcut letter): Delete skips its confirmation. */
  shiftKey: boolean;
  /**
   * Leaves the menu open instead of closing it after `onSelect`: for an item
   * that swaps the menu's body, such as "New worktree…" turning the worktree
   * menu into a small form.
   */
  keepOpen(): void;
}

/** An icon button at the end of an item's row with an action of its own (a worktree's remove). */
export interface SidebarMenuSecondaryAction {
  /** Its accessible name and tooltip. */
  label: string;
  icon: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: (event: SidebarMenuSelectEvent) => void;
}

export type SidebarMenuItem =
  | {
      type: "item";
      id: string;
      label: string;
      icon?: ReactNode;
      /** One letter that activates the item while the menu has focus. */
      shortcut?: string;
      /** Right-aligned hint shown instead of the shortcut (a worktree's "main"). */
      note?: string;
      /** Tooltip: what the label shortens (a project's full path). */
      title?: string;
      /** A choice: shows a check mark (true) or an empty slot (false) instead of `icon`. */
      checked?: boolean;
      mono?: boolean;
      /** A path (or a branch): cut at its left, where it differs least. */
      path?: boolean;
      danger?: boolean;
      disabled?: boolean;
      /** Shown on the right of a disabled item, in place of its shortcut. */
      disabledReason?: string;
      /** Shown before the note: a project's running and unread counts. */
      badge?: ReactNode;
      /** Arrow keys reach it right after its item. */
      secondary?: SidebarMenuSecondaryAction;
      onSelect: (event: SidebarMenuSelectEvent) => void;
    }
  | { type: "separator"; id: string }
  | { type: "header"; id: string; label: string }
  /** Shown as given in the item's place (a classic menu's confirmation row); its buttons mark themselves as items. */
  | { type: "custom"; id: string; content: ReactNode };

export type SidebarMenuCloseReason = "escape" | "outside" | "select" | "cancel";

/**
 * A field above the items that narrows the menu's choices (the items with
 * `checked`) by label, note and title, shown once there are
 * `SIDEBAR_MENU_FILTER_MIN_CHOICES` of them. Other items (an action such as
 * "New worktree…") always show.
 */
export interface SidebarMenuFilter {
  placeholder: string;
  /** Shown when no choice matches. */
  emptyLabel: string;
  /** Choices needed for the field, if not `SIDEBAR_MENU_FILTER_MIN_CHOICES` (a classic project menu's 9, as on main). */
  minChoices?: number;
}

export const SIDEBAR_MENU_FILTER_MIN_CHOICES = 8;

type ActionItem = Extract<SidebarMenuItem, { type: "item" }>;

/** What activating an item or its secondary action needs. */
export type MenuAction = Pick<ActionItem, "disabled" | "onSelect">;

/**
 * The enabled item a typed letter activates: its `shortcut`, case-insensitive
 * (Shift+D still means D, and tells Delete to skip its confirmation).
 */
export function findSidebarMenuShortcut(items: readonly SidebarMenuItem[] | undefined, key: string): ActionItem | null {
  if (!items || key.length !== 1) return null;
  const wanted = key.toLowerCase();
  for (const item of items) {
    if (item.type === "item" && !item.disabled && item.shortcut && item.shortcut.toLowerCase() === wanted) return item;
  }
  return null;
}

function isChoice(item: SidebarMenuItem): boolean {
  return item.type === "item" && item.checked !== undefined;
}

/** Whether `items` have enough choices for a filter field. */
export function sidebarMenuHasFilter(items: readonly SidebarMenuItem[] | undefined, minChoices = SIDEBAR_MENU_FILTER_MIN_CHOICES): boolean {
  return (items ?? []).filter(isChoice).length >= minChoices;
}

/**
 * The items a filter `query` leaves: the choices whose label, note or title
 * contains it (case-insensitive), and every item that is not a choice.
 */
export function filterSidebarMenuItems(items: readonly SidebarMenuItem[], query: string): SidebarMenuItem[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [...items];
  return items.filter((item) => item.type !== "item" || item.checked === undefined
    || [item.label, item.note, item.title].some((text) => text?.toLowerCase().includes(wanted)));
}

/**
 * The portal is outside the sidebar in the page, but React still bubbles its
 * events to the components that rendered it: a click on an item would reach
 * the session row underneath in the component tree and select it. Events stop
 * at the menu.
 */
function stopReactPropagation(event: SyntheticEvent) {
  event.stopPropagation();
}

function stopContextMenu(event: SyntheticEvent) {
  event.preventDefault();
  event.stopPropagation();
}

const isolateEvents = {
  onClick: stopReactPropagation,
  onDoubleClick: stopReactPropagation,
  onMouseDown: stopReactPropagation,
  onMouseUp: stopReactPropagation,
  onPointerDown: stopReactPropagation,
  onPointerUp: stopReactPropagation,
  onKeyDown: stopReactPropagation,
  onKeyUp: stopReactPropagation,
  onFocus: stopReactPropagation,
  onBlur: stopReactPropagation,
  onContextMenu: stopContextMenu,
};

export interface SidebarMenuSurfaceProps {
  sheet: boolean;
  ariaLabel: string;
  title?: string;
  items?: SidebarMenuItem[];
  filter?: SidebarMenuFilter;
  /** The filter field's text. */
  filterQuery?: string;
  onFilterQueryChange?: (query: string) => void;
  children?: ReactNode;
  cancelLabel: string;
  focusCancel?: boolean;
  width?: number;
  classic?: boolean;
  footer?: ReactNode;
  surfaceRef?: Ref<HTMLDivElement>;
  onActivate: (action: MenuAction, shiftKey: boolean) => void;
  onClose: (reason: "outside" | "cancel") => void;
}

/**
 * Enter is taken on the button rather than left to its click, which would
 * not say whether Shift was held.
 */
function activateOnEnter(action: MenuAction, onActivate: SidebarMenuSurfaceProps["onActivate"]) {
  return (event: ReactKeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    onActivate(action, event.shiftKey);
  };
}

function MenuItemButton({ item, onActivate }: { item: ActionItem; onActivate: SidebarMenuSurfaceProps["onActivate"] }) {
  const choice = item.checked !== undefined;
  const className = [
    "sidebar-menu-item",
    choice ? "is-choice" : "",
    item.danger ? "is-danger" : "",
    item.checked ? "is-checked" : "",
  ].filter(Boolean).join(" ");
  const labelClassName = ["sidebar-menu-label", item.mono ? "is-mono" : "", item.path ? "is-path" : ""].filter(Boolean).join(" ");
  let trailing: ReactNode = null;
  if (item.disabled && item.disabledReason) {
    trailing = <span className="sidebar-menu-note">{item.disabledReason}</span>;
  } else if (item.note) {
    trailing = <span className="sidebar-menu-note">{item.note}</span>;
  } else if (item.shortcut) {
    trailing = <kbd className="sidebar-menu-shortcut">{item.shortcut}</kbd>;
  }
  const button = (
    <button
      type="button"
      role={choice ? "menuitemradio" : "menuitem"}
      aria-checked={choice ? item.checked : undefined}
      aria-disabled={item.disabled ? true : undefined}
      aria-keyshortcuts={item.shortcut && !item.disabled ? item.shortcut.toUpperCase() : undefined}
      tabIndex={-1}
      title={item.title}
      data-sidebar-menu-item=""
      className={className}
      onClick={(event) => onActivate(item, event.shiftKey)}
      onKeyDown={activateOnEnter(item, onActivate)}
    >
      <span className="sidebar-menu-icon">
        {choice ? (item.checked ? <CheckIcon size={13} /> : null) : item.icon}
      </span>
      <span className={labelClassName}>{item.path ? <span>{item.label}</span> : item.label}</span>
      {item.badge}
      {trailing}
    </button>
  );
  const secondary = item.secondary;
  if (!secondary) return button;
  return (
    <div className={choice ? "sidebar-menu-row is-choice" : "sidebar-menu-row"} role="none">
      {button}
      <button
        type="button"
        role="menuitem"
        aria-label={secondary.label}
        aria-disabled={secondary.disabled ? true : undefined}
        tabIndex={-1}
        title={secondary.label}
        data-sidebar-menu-item=""
        className={secondary.danger ? "sidebar-menu-secondary is-danger" : "sidebar-menu-secondary"}
        onClick={(event) => onActivate(secondary, event.shiftKey)}
        onKeyDown={activateOnEnter(secondary, onActivate)}
      >
        {secondary.icon}
      </button>
    </div>
  );
}

/**
 * The menu or sheet itself, without the portal, placement, focus or key
 * handling `SidebarMenu` adds around it.
 */
export function SidebarMenuSurface({
  sheet,
  ariaLabel,
  title,
  items,
  filter,
  filterQuery = "",
  onFilterQueryChange,
  children,
  cancelLabel,
  focusCancel = false,
  width = DEFAULT_MENU_WIDTH,
  classic = false,
  footer,
  surfaceRef,
  onActivate,
  onClose,
}: SidebarMenuSurfaceProps) {
  const custom = hasCustomMenuBody(children);
  const hasFooter = !custom && hasCustomMenuBody(footer);
  const filtered = filter !== undefined && !custom && sidebarMenuHasFilter(items, filter.minChoices);
  const shown = filtered ? filterSidebarMenuItems(items ?? [], filterQuery) : items ?? [];
  const list = shown.map((item) => {
    if (item.type === "separator") return <div key={item.id} className="sidebar-menu-separator" role="separator" />;
    if (item.type === "header") return <div key={item.id} className="sidebar-menu-header" role="presentation">{item.label}</div>;
    if (item.type === "custom") return <div key={item.id} className="sidebar-menu-custom" role="none">{item.content}</div>;
    return <MenuItemButton key={item.id} item={item} onActivate={onActivate} />;
  });
  // A menu holds only its items: the field and what it found stand before
  // the list, a footer after it, inside a dialog (the sheet is one already).
  const body = custom ? children : filtered || hasFooter ? (
    <>
      {/* On a phone the field takes no focus by itself: the keyboard would cover the sheet. */}
      {filtered && (
        <div className="sidebar-menu-filter">
          <input
            className="sidebar-menu-filter-input"
            value={filterQuery}
            placeholder={filter.placeholder}
            aria-label={filter.placeholder}
            autoComplete="off"
            spellCheck={false}
            data-sidebar-menu-filter=""
            data-sidebar-menu-autofocus={sheet ? undefined : ""}
            onChange={(event) => onFilterQueryChange?.(event.target.value)}
          />
        </div>
      )}
      {filtered && (
        <div role="status">
          {filterQuery.trim() && !shown.some(isChoice) && <div className="sidebar-menu-empty">{filter.emptyLabel}</div>}
        </div>
      )}
      <div role="menu" aria-label={ariaLabel}>{list}</div>
      {hasFooter && footer}
    </>
  ) : list;
  const menuRole = custom || filtered || hasFooter ? undefined : "menu";

  if (!sheet) {
    return (
      <div
        ref={surfaceRef}
        className={classic ? "sidebar-menu is-classic" : "sidebar-menu"}
        role={menuRole ?? "dialog"}
        aria-label={ariaLabel}
        style={{ width }}
        {...isolateEvents}
      >
        {body}
      </div>
    );
  }

  return (
    <div className="sidebar-sheet-layer" {...isolateEvents}>
      {/* The backdrop takes the tap that closes the sheet, so it reaches neither the
          drawer's own backdrop (which would close the sidebar) nor a row. */}
      <div className="sidebar-sheet-backdrop" aria-hidden="true" onClick={() => onClose("outside")} />
      <div ref={surfaceRef} className="sidebar-sheet" role="dialog" aria-modal="true" aria-label={ariaLabel}>
        {title ? <div className="sidebar-sheet-title">{title}</div> : null}
        <div className="sidebar-sheet-body" role={menuRole} aria-label={menuRole ? ariaLabel : undefined}>{body}</div>
        <button
          type="button"
          className="sidebar-sheet-cancel"
          data-sidebar-menu-autofocus={focusCancel ? "" : undefined}
          onClick={() => onClose("cancel")}
        >
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}

export const DEFAULT_MENU_WIDTH = 208;

/**
 * Whether `children` is a custom body. Two conditional bodies side by side
 * arrive as an array (`[false, false]` while neither shows), which is no body.
 */
export function hasCustomMenuBody(children: ReactNode): boolean {
  return Children.toArray(children).length > 0;
}
