// Settings › MCP view state (components/McpConfig.tsx and its hooks): what is loaded, what a save or change is doing,
// and the notices it leaves.

import type { McpResponse } from "@pi2web/shared/mcp-api-responses";
import type { McpScope } from "@pi2web/shared/mcp-api-types";
import type { McpActionFailure, McpLoadFailure } from "@/lib/api/mcp";

/** What the panel has loaded; a project the route refused leaves the global listing and `projectError`. */
export type McpConfigLoad =
  | { state: "loading" }
  | { state: "failed"; error: McpLoadFailure }
  | { state: "loaded"; data: McpResponse; projectError?: McpLoadFailure };

/** What saving the Code mode choice, mode or budget is doing: nothing, waiting for the route, or why it failed. */
export interface McpCodemodeSaveState {
  saving: boolean;
  error: McpLoadFailure | null;
  /** What the save is about, so its state shows in that row; the choice when absent. */
  target?: "preference" | "mode" | "inlineBudget";
}

/** What the last group switch left undone, under that group's heading. */
export interface McpGroupStatus {
  scope: McpScope;
  /** Servers that reference P2W_PASSWORD, which the switch left off. */
  keptOff: number;
  /** The servers the route refused, of `total` asked for. */
  failures: { name: string; failure: McpActionFailure }[];
  total: number;
  /** The request as a whole failed. */
  error?: McpActionFailure;
}

/**
 * A removal that can still be undone, while its notice shows: the token the
 * route answered with, never the entry, which stays on the server.
 */
export interface McpUndoNotice {
  token: string;
  scope: McpScope;
  name: string;
  path: string;
  /** How long the route holds it, from when the notice appeared. */
  expiresInMs: number;
  undoing: boolean;
  error?: McpActionFailure;
}

/** What the last Add wrote, while its notice shows: the server, its file, and the folder it trusted. */
export interface McpAddedNotice {
  scope: McpScope;
  name: string;
  path: string;
  key: string;
  /** The project folder the Add trusted in the same step. */
  trustedFolder?: string;
}

/**
 * Where focus goes once a change is answered and nothing waits any more: the
 * button it was started from (disabled meanwhile, which dropped focus to the
 * page). A new object per change, so the same button twice still counts.
 */
export interface McpFocusBack {
  control: HTMLButtonElement | HTMLSelectElement | null;
  /**
   * The change took its control away with the pane it sat in (an Add that
   * worked, whether its button or Cmd/Ctrl+Enter in the box started it):
   * focus goes to the selected row once it fell to the page.
   */
  toSelectedRow?: boolean;
}

/** A change to one server that failed, shown in that server's detail pane. */
export interface McpActionErrorState {
  key: string;
  failure: McpActionFailure;
}
