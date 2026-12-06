// What the sidebar keeps in this browser: the last folder picked by hand, the
// unfolded workflow runs, the folded remote PCs and the unread markers. Best effort: storage that is full, blocked or missing
// reads as empty and writes nothing.
import { UNREAD_SESSIONS_STORAGE_KEY, parseUnreadMarks, serializeUnreadMarks } from "./unread-markers";

const LAST_CUSTOM_CWD_STORAGE_KEY = "pi-web:last-custom-cwd";

export function loadLastCustomCwd(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(LAST_CUSTOM_CWD_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveLastCustomCwd(cwd: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAST_CUSTOM_CWD_STORAGE_KEY, cwd);
  } catch {
    // Persistence is best-effort.
  }
}

// [agentic-fork] Projects whose "Workflow runs" are unfolded (folded by default).
const WORKFLOW_RUNS_KEY = "pi-web:workflow-runs-expanded";

/** The projects whose "Workflow runs" this browser keeps unfolded; null when nothing usable is stored. */
export function loadWorkflowRunsExpanded(): string[] | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(WORKFLOW_RUNS_KEY) ?? "[]") as unknown;
    return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : null;
  } catch {
    // no storage: folded
    return null;
  }
}

export function saveWorkflowRunsExpanded(projectKeys: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(WORKFLOW_RUNS_KEY, JSON.stringify([...projectKeys]));
  } catch {
    // kept for this page only
  }
}

// Remote PCs whose header is folded in the sidebar (T12.4/2; open by default).
const DEVICES_COLLAPSED_KEY = "pi2web:devices-collapsed";

export function loadDevicesCollapsed(): string[] {
  try {
    const saved = JSON.parse(window.localStorage.getItem(DEVICES_COLLAPSED_KEY) ?? "[]") as unknown;
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string").slice(0, 200) : [];
  } catch {
    // no storage: open
    return [];
  }
}

export function saveDevicesCollapsed(deviceIds: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(DEVICES_COLLAPSED_KEY, JSON.stringify([...deviceIds]));
  } catch {
    // kept for this page only
  }
}

export function loadUnreadMarks(): Map<string, number> {
  if (typeof window === "undefined") return new Map();
  try {
    return parseUnreadMarks(window.localStorage.getItem(UNREAD_SESSIONS_STORAGE_KEY));
  } catch {
    return new Map();
  }
}

export function saveUnreadMarks(marks: ReadonlyMap<string, number>): void {
  if (typeof window === "undefined") return;
  try {
    const value = serializeUnreadMarks(marks);
    if (value === null) window.localStorage.removeItem(UNREAD_SESSIONS_STORAGE_KEY);
    else window.localStorage.setItem(UNREAD_SESSIONS_STORAGE_KEY, value);
  } catch {
    // ignore storage quota / privacy-mode errors
  }
}
