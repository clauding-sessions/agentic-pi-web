// What the session sidebar's toast shows (components/SidebarToast.tsx).

export interface SidebarToastAction {
  id: string;
  label: string;
  onClick: () => void;
}

export interface SidebarToastData {
  id: number;
  message: string;
  /**
   * Text after `message` that stays in view when the line is too long: only
   * `message` is cut (a fork's name before its suffix, "Forked “PR#1030 状态…"
   * then " · 3f9a”").
   */
  tail?: string;
  actions: SidebarToastAction[];
  /** Stays until answered or dismissed: a question (an upload's Replace or Skip), not a notice. */
  sticky?: boolean;
}
