// Types only. The server side of this file lives in the bridge (T7.3); the web app needs just these shapes.

import type { SubagentRunInfo } from "./subagents";

export interface SubagentToolDetails {
  kind: "pi-web-subagent";
  sessionId: string;
  profile: string;
  description: string;
  status: SubagentRunInfo["status"];
  runInBackground: boolean;
  createdAt: string;
  completedAt?: string;
  error?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  worktreeCleanupError?: string;
}

/** A `remote_task` call's result (modules/remote task-tool.ts, T12.5): the session it ran on a remote PC. */
export interface RemoteTaskToolDetails {
  kind: "pi2web-remote-task";
  sessionId: string;
  pc: string;
  folder?: string;
  description: string;
  /** `running`: the call ended before the run (background mode, a wait that ran out); the run reports later. */
  status: "running" | "completed" | "failed" | "aborted";
}

/** The session a tool card opens in a tab (a subagent's, a remote task's), with the tab's label. */
export function toolCardSession(value: unknown): { sessionId: string; label: string } | null {
  if (!value || typeof value !== "object") return null;
  const details = value as Partial<SubagentToolDetails> | Partial<RemoteTaskToolDetails>;
  if (typeof details.sessionId !== "string") return null;
  if (details.kind === "pi-web-subagent") return { sessionId: details.sessionId, label: details.description || details.profile || details.sessionId };
  if (details.kind === "pi2web-remote-task") return { sessionId: details.sessionId, label: details.description || details.pc || details.sessionId };
  return null;
}
