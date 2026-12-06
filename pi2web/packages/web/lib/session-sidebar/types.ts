// The shapes the session sidebar's hooks and views hand each other
// (components/SessionSidebar.tsx).
import type { SidebarRow } from "@/lib/session-tree/types";

/** A folder /api/cwd/validate resolved: its project's root and stable key. */
export interface ValidatedProject {
  cwd: string;
  root: string;
  key: string;
}

export type SessionRow = Extract<SidebarRow, { kind: "session" }>;
