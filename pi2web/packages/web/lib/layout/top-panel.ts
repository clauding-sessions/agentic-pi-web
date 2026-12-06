// The top bar's panels: one open at a time, as a dropdown under the bar.

export type TopPanel = "agents" | "branches" | "system" | "tools" | "session" | "debug";

export interface TopPanelPosition {
  top: number;
  left: number;
  width: number;
}

// app/globals.css: 36px, 44px on a phone or touch screen.
export const TOP_BAR_ICON_BUTTON_SIZE = "var(--top-bar-height)";

const AGENT_PANEL_WIDTH = 420;

/** Under the bar, its full width; the Agents switcher stays a narrow column at its left. */
export function topPanelPosition(panel: TopPanel, bar: { bottom: number; left: number; width: number }): TopPanelPosition {
  if (panel === "agents") return { top: bar.bottom, left: bar.left, width: Math.min(AGENT_PANEL_WIDTH, bar.width) };
  return { top: bar.bottom, left: bar.left, width: bar.width };
}
