// Settings on a phone: a split view shows one pane at a time, and the open detail names itself in
// the title. The panel provides the navigation; its rows and add buttons use it.
import { createContext, type Ref, useContext, useLayoutEffect, useRef } from "react";

/**
 * A phone shows a split view one pane at a time: the list, then the detail a
 * row opens (SettingsPanel keeps the level and a Back button). Without a
 * provider, as outside Settings, both panes stack as before.
 */
export interface ConfigDetailNavigation {
  detailOpen: boolean;
  openDetail: () => void;
  closeDetail: () => void;
  /** The active row's label, the phone's title over its detail. */
  reportDetailTitle: (title: string) => void;
}

export const ConfigDetailNavigationContext = createContext<ConfigDetailNavigation | null>(null);

/** Opens or closes the detail pane on a phone; no-ops elsewhere. */
export function useConfigDetailNavigation(): ConfigDetailNavigation {
  return useContext(ConfigDetailNavigationContext) ?? NO_DETAIL_NAVIGATION;
}

const NO_DETAIL_NAVIGATION: ConfigDetailNavigation = {
  detailOpen: false,
  openDetail: () => {},
  closeDetail: () => {},
  reportDetailTitle: () => {},
};

/**
 * An active row or add button names the open detail: its text, read after
 * each render, so a rename shows at once. A row's `.config-sidebar-text` is
 * its name without badges and counts.
 */
export function useReportDetailTitle(active: boolean, ref: Ref<HTMLButtonElement> | undefined) {
  const { detailOpen, reportDetailTitle } = useConfigDetailNavigation();
  const nodeRef = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const node = nodeRef.current;
    // Settings keeps visited sections mounted, hidden: only the one on screen names its detail.
    if (!active || !detailOpen || !node || node.closest("[hidden]")) return;
    const text = (node.querySelector(".config-sidebar-text") ?? node).textContent?.trim();
    if (text) reportDetailTitle(text);
  });
  return (node: HTMLButtonElement | null) => {
    nodeRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  };
}
