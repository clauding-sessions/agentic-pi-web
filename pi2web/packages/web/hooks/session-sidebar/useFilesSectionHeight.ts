import { useCallback, useEffect, useRef } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useResizablePanel } from "@/hooks/useResizablePanel";

/**
 * The files section below the sessions (the desktop's default layout). Its
 * height is the separator's, kept per browser: at least its header row (the
 * keys in it), the picker's row and about six tree rows; at
 * most what leaves the sessions SESSIONS_SECTION_MIN_HEIGHT (a few rows, the
 * CSS min-height of their panel). By default 45% of the sidebar under its
 * toolbar row; the 320px stands in until that is measured. A sidebar shorter
 * than both minimums shrinks the files section in CSS (app/sidebar.css).
 */
const FILES_SECTION_MIN_HEIGHT = 220;
const FILES_SECTION_MAX_HEIGHT = 2000;
const FILES_SECTION_DEFAULT_HEIGHT = 320;
const FILES_SECTION_DEFAULT_SHARE = 0.45;
const SESSIONS_SECTION_MIN_HEIGHT = 120;
const SIDEBAR_HEADER_HEIGHT = 36;

/**
 * The files section's height below the sessions, on the sidebar's root
 * (--sidebar-files-height: the files panel's height, and what the toast
 * stays above). The separator's size is the user's; a sidebar too short
 * for it shows less without saving that (persistClamp: false). The hook
 * runs in both layouts; only the separator and the CSS use it.
 */
export function useFilesSectionHeight(stacked: boolean) {
  const { t } = useI18n();
  // The toolbar row (components/session-sidebar/SidebarHeader.tsx).
  const headerRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLDivElement | null>(null);
  const filesHeightRef = useRef(FILES_SECTION_DEFAULT_HEIGHT);
  // What the two sections share: the sidebar under its toolbar row (the
  // window's height before it is laid out).
  const sidebarBodyHeight = useCallback(() => {
    const root = sidebarRef.current;
    const header = headerRef.current;
    if (!root || !header || root.clientHeight === 0) return window.innerHeight - SIDEBAR_HEADER_HEIGHT;
    return root.clientHeight - header.offsetHeight;
  }, []);
  const getDefaultFilesHeight = useCallback(() => Math.round(sidebarBodyHeight() * FILES_SECTION_DEFAULT_SHARE), [sidebarBodyHeight]);
  const getMaxFilesHeight = useCallback(() => sidebarBodyHeight() - SESSIONS_SECTION_MIN_HEIGHT, [sidebarBodyHeight]);
  const filesSizer = useResizablePanel({
    ariaLabel: t("sidebar.resizeFiles"),
    axis: "vertical",
    cssVariable: "--sidebar-files-height",
    defaultWidth: FILES_SECTION_DEFAULT_HEIGHT,
    getDefaultWidth: getDefaultFilesHeight,
    getMaxWidth: getMaxFilesHeight,
    growthDirection: "up",
    maxWidth: FILES_SECTION_MAX_HEIGHT,
    minWidth: FILES_SECTION_MIN_HEIGHT,
    persistClamp: false,
    storageKey: "pi-web:sidebar-files-height",
    widthRef: filesHeightRef,
  });
  const filesSizerPanelRef = filesSizer.panelRef;
  const setSidebarRoot = useCallback((element: HTMLDivElement | null) => {
    sidebarRef.current = element;
    filesSizerPanelRef.current = element;
  }, [filesSizerPanelRef]);
  // The window is not the only thing that changes the sidebar's height (the
  // layout coming back from tabs, the sidebar's own changes): the files'
  // height is fitted again whenever the root resizes, so the sessions keep
  // their minimum, and grows back to the user's size when there is room.
  const reclampFilesHeight = filesSizer.reclampWidth;
  useEffect(() => {
    const root = sidebarRef.current;
    if (!stacked || !root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => reclampFilesHeight());
    observer.observe(root);
    return () => observer.disconnect();
  }, [reclampFilesHeight, stacked]);

  return { headerRef, setSidebarRoot, filesSizer };
}

export type FilesSectionHeight = ReturnType<typeof useFilesSectionHeight>;
