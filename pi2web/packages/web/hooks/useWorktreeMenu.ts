// The project and worktree picker's menus (components/ProjectWorktreePicker.tsx): which one is open and where, the
// "New worktree…" form and a removal's question in place of the list, and the answers to both, which count only for
// the menu that asked.

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { NewSessionTarget, ProjectChoice, WorktreeChoice } from "@/lib/sessions/new-session-context";
import type { SidebarMenuAnchor } from "@/lib/session-sidebar/sidebar-menu-placement";
import { errorMessage } from "@/lib/errors";

/** The picker's two controls. A pick names the one it came from. */
export type ProjectWorktreeControl = "project" | "worktree";

/** How a linked checkout's removal went: a checkout with changes waits for a force. */
export type WorktreeRemoval = "removed" | "dirty" | { error: string };

/** What the owner reaches through `handleRef`. */
export interface ProjectWorktreePickerHandle {
  /** The control's button, while it is shown. */
  button(control: ProjectWorktreeControl): HTMLButtonElement | null;
  /** Opens the control's menu below its button (the sessions tab's "Open another project…"). */
  openMenu(control: ProjectWorktreeControl): void;
}

export type WorktreeMenuBody =
  | { kind: "create"; busy: boolean; error: string | null }
  /** A removal that needs an answer: a checkout with changes (force?), or one that failed. */
  | { kind: "remove"; worktree: WorktreeChoice; dirty: boolean; busy: boolean; error: string | null };

interface WorktreeMenuState {
  /**
   * One per opening, and a new one for the "New worktree…" form: an answer
   * for an older one changes nothing. A removal's question keeps the id of
   * the list it came from.
   */
  id: number;
  kind: ProjectWorktreeControl;
  anchor: SidebarMenuAnchor;
  opener: HTMLElement;
  width: number;
  /** In place of the worktree list (classic: below it, or in the checkout's row). */
  body: WorktreeMenuBody | null;
  /** A checkout is being removed from the list: the remove buttons wait. */
  removing: boolean;
}

/** Narrower than this, a files box's menu keeps this width instead of the box's. */
const STACKED_MENU_MIN_WIDTH = 220;

interface WorktreeMenuOptions {
  layout: "inline" | "stacked" | "row";
  project: ProjectChoice | null | undefined;
  handleRef?: Ref<ProjectWorktreePickerHandle>;
  onPick: (target: NewSessionTarget, from: ProjectWorktreeControl) => void;
  onRefreshWorktrees: () => void;
  onCreateWorktree: (project: ProjectChoice, branch: string) => Promise<{ path: string } | { error: string }>;
  onRemoveWorktree?: (project: ProjectChoice, path: string, force: boolean) => Promise<WorktreeRemoval>;
}

export function useWorktreeMenu({ layout, project, handleRef, onPick, onRefreshWorktrees, onCreateWorktree, onRemoveWorktree }: WorktreeMenuOptions) {
  const [menu, setMenu] = useState<WorktreeMenuState | null>(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const menuIdRef = useRef(0);
  const projectRef = useRef<HTMLButtonElement>(null);
  const worktreeRef = useRef<HTMLButtonElement>(null);
  // An answer that arrives after the picker went away (the composer moved,
  // the first message went out) starts nothing: nobody asks for it any more.
  const mountedRef = useRef(false);
  // The newest props for an answer that arrives later.
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  // The files' picker, either way its boxes are laid out.
  const stacked = layout !== "inline";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const nextId = () => {
    menuIdRef.current += 1;
    return menuIdRef.current;
  };
  const closeMenu = () => setMenu(null);

  const openMenu = (kind: ProjectWorktreeControl, opener: HTMLElement) => {
    const rect = opener.getBoundingClientRect();
    // At least as wide as its box, as main's dropdowns were.
    const width = Math.max(stacked ? STACKED_MENU_MIN_WIDTH : kind === "project" ? 260 : 240, Math.round(rect.width));
    // In the row the worktree box is the right one, narrower than its menu:
    // the menu grows leftward from its right edge, over the sidebar rather
    // than past it over the chat.
    const align = layout === "row" && kind === "worktree" ? "end" : "start";
    setMenu({
      id: nextId(),
      kind,
      anchor: { kind: "rect", rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }, align },
      opener,
      width,
      body: null,
      removing: false,
    });
    // Worktrees come and go outside this page (the CLI, another window).
    if (kind === "worktree") onRefreshWorktrees();
  };
  const openMenuRef = useRef(openMenu);
  openMenuRef.current = openMenu;

  useImperativeHandle(handleRef, () => ({
    button: (control) => (control === "worktree" ? worktreeRef : projectRef).current,
    openMenu: (control) => {
      const button = (control === "worktree" ? worktreeRef : projectRef).current;
      if (button) openMenuRef.current(control, button);
    },
  }), []);

  /** Changes the menu if it is still the one `id` names. */
  const updateMenu = (id: number, change: (state: WorktreeMenuState) => WorktreeMenuState | null) => {
    setMenu((state) => (state?.id === id ? change(state) : state));
  };

  // A new body is a new menu: what the list was still waiting for is dropped.
  const showBody = (body: WorktreeMenuBody | null) => {
    const id = nextId();
    setMenu((state) => (state?.kind === "worktree" ? { ...state, id, body, removing: false } : state));
  };

  const createWorktree = async (branch: string) => {
    const state = menuRef.current;
    if (!state || state.body?.kind !== "create" || !project) return;
    const { id } = state;
    const setForm = (busy: boolean, error: string | null) => {
      updateMenu(id, (menuState) => ({ ...menuState, body: { kind: "create", busy, error } }));
    };
    setForm(true, null);
    let result: { path: string } | { error: string };
    try {
      result = await onCreateWorktree(project, branch);
    } catch (e) {
      result = { error: errorMessage(e) };
    }
    if (!mountedRef.current) return;
    if ("error" in result) {
      setForm(false, result.error);
      return;
    }
    // Closed meanwhile: the worktree exists, and the sidebar lists it, but
    // nobody asked to move there any more.
    if (menuRef.current?.id !== id) return;
    setMenu(null);
    onPickRef.current({ cwd: result.path, projectKey: project.key, projectRoot: project.root }, "worktree");
  };

  const removeWorktree = async (worktree: WorktreeChoice, force: boolean) => {
    const state = menuRef.current;
    if (!state || !project || !onRemoveWorktree) return;
    const { id } = state;
    updateMenu(id, (menuState) => ({
      ...menuState,
      removing: true,
      body: menuState.body?.kind === "remove" ? { ...menuState.body, busy: true, error: null } : menuState.body,
    }));
    let result: WorktreeRemoval;
    try {
      result = await onRemoveWorktree(project, worktree.path, force);
    } catch (e) {
      result = { error: errorMessage(e) };
    }
    if (!mountedRef.current) return;
    updateMenu(id, (menuState) => {
      // Removed: back to the list, which the owner fetches again.
      if (result === "removed") return { ...menuState, removing: false, body: null };
      const dirty = result === "dirty" || (menuState.body?.kind === "remove" && menuState.body.dirty);
      return {
        ...menuState,
        removing: false,
        body: { kind: "remove", worktree, dirty, busy: false, error: result === "dirty" ? null : result.error },
      };
    });
  };

  return { menu, projectRef, worktreeRef, openMenu, closeMenu, showBody, createWorktree, removeWorktree };
}
