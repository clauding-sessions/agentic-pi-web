// The sidebar's own UI state for sessions and projects: which session families
// are pinned or archived, which projects are pinned, the order of the project
// groups, the names the user gave projects, and when sessions were last read
// (each browser's unread markers clear against it). It is pi-web's state,
// never written into a session's `.jsonl`, so the pi CLI does not see it. The
// server keeps it in Pi2Web's state directory (`modules/sessions`); this module
// and `ui-state-apply.ts` hold the types and the pure rules both sides apply,
// so the client can apply a change optimistically exactly as the server will.

export const SESSION_UI_STATE_VERSION = 1;
/** The session ids pi writes (UUIDs); same as `lib/session-reader.ts`. */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
export const MAX_SESSION_UI_IDS_PER_REQUEST = 500;
/** Longest projectKey or project root a request or the file may carry. */
export const MAX_PROJECT_STRING_LENGTH = 4096;
/** Most projectKeys `projectOrder` holds. */
export const MAX_PROJECT_ORDER_KEYS = 1000;
/**
 * Most UTF-8 bytes `projectOrder` takes as JSON. Keys may be 4096 characters,
 * a CJK character is 3 bytes and a Windows `\` doubles in JSON: the count
 * alone would let the list outgrow the file's own size limit, and a file over
 * it can no longer be read or written (pins and archive included).
 */
export const PROJECT_ORDER_MAX_BYTES = 256 * 1024;
/** Most characters (code points) a project's display name may have. */
export const MAX_PROJECT_NAME_LENGTH = 80;
/** Most display names `projectNames` holds. */
export const MAX_PROJECT_NAMES = 1000;
/** Most UTF-8 bytes `projectNames` takes as JSON: its keys are projectKeys, as long as the order's. */
export const PROJECT_NAMES_MAX_BYTES = 256 * 1024;
/**
 * Most sessions `readAt` holds; the oldest reads go first. A read only matters
 * against a marker set after an earlier read, so old ones are cheap to lose.
 */
export const MAX_READ_AT_ENTRIES = 2000;

/** Epoch ms, keyed by the FAMILY ROOT session id. */
export interface SessionUiFamilyState { pinnedAt?: number; archivedAt?: number }
/** Keyed by projectKey (`workspaceKeyOf`). */
export interface SessionUiProjectState { pinnedAt: number; root: string }
export interface SessionUiState {
  version: 1;
  /** Monotonic, bumped by the server on every changing write. */
  revision: number;
  sessions: Record<string, SessionUiFamilyState>;
  projects: Record<string, SessionUiProjectState>;
  /**
   * projectKeys of the sidebar's groups, top first, pinned and other projects
   * in one list (each band keeps the relative order of its own keys). Keys of
   * projects no longer shown stay, so a project that comes back takes its old
   * place. Absent while empty.
   */
  projectOrder?: string[];
  /**
   * Display names by projectKey, shown instead of the folder name (the group
   * menu's Rename…). Only a label: the root, the key and the sessions stay as
   * they are. Absent while empty.
   */
  projectNames?: Record<string, string>;
  /**
   * When the session was last seen by someone actually looking at a page
   * (the server's epoch ms, keyed by session id; `lib/session-sidebar/unread-markers.ts`).
   * Each browser keeps its own unread markers; a read here clears the ones
   * set before it, in every browser. Absent while empty.
   */
  readAt?: Record<string, number>;
}
/** Where a moved project goes, next to its anchor. */
export type ProjectMovePosition = "before" | "after";
/** One family's flags before a change, for undo; null = absent. */
export interface SessionUiFlagsSnapshot { id: string; pinnedAt: number | null; archivedAt: number | null }

export type SessionUiStateRequest =
  | { action: "set"; ids: string[]; pinned: boolean }
  | { action: "set"; ids: string[]; archived: boolean }
  /** Undo: writes back exact prior values (null = absent). */
  | { action: "restore"; entries: SessionUiFlagsSnapshot[] }
  | { action: "pin-project"; projectKey: string; root: string; pinned: boolean }
  /** New projects, top first: the ones `projectOrder` lacks go in front of it. Never pushes a key out. */
  | { action: "add-projects"; keys: string[] }
  /**
   * A drag or Move up/down: `projectKey` goes right before or after
   * `anchorKey`. `add` (the moved project's band's unsaved keys, top first) is
   * added first, so the move lands where the user saw it.
   */
  | { action: "move-project"; projectKey: string; anchorKey: string; position: ProjectMovePosition; add: string[] }
  /** A project's display name; null (or an empty name) removes it, and the folder name shows again. */
  | { action: "rename-project"; projectKey: string; name: string | null }
  /** Someone looking at a page has seen these sessions: their `readAt` becomes the time of the request. */
  | { action: "read"; ids: string[] };

export interface SessionUiStateResponse { state: SessionUiState }

/** Why `POST /api/sessions/ui-state` refused; `error` is English diagnostic text. "full": no room for another project name. */
export type SessionUiStateRefusalReason = "request-denied" | "content-type" | "invalid-request" | "full" | "locked" | "internal";
export interface SessionUiStateErrorResponse { error: string; reason: SessionUiStateRefusalReason }

export const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Epoch ms as the file and requests carry them. */
export function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_PATTERN.test(value);
}

/** `__proto__` would set the record's prototype instead of adding a key. */
export function isProjectString(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= MAX_PROJECT_STRING_LENGTH
    && value !== "__proto__";
}

// C0 and C1 controls (tab and line breaks among them) and the Unicode line
// and paragraph separators: a display name is one line of text.
// eslint-disable-next-line no-control-regex -- control characters are what is matched
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * A project display name as it is stored: trimmed, one line, at most
 * MAX_PROJECT_NAME_LENGTH characters. Null for none (null, or nothing but
 * spaces): the folder name shows. Undefined when `value` is no name, which a
 * request is refused for and the file drops.
 */
export function projectDisplayName(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  if (!name) return null;
  if (NOT_ONE_LINE.test(name) || [...name].length > MAX_PROJECT_NAME_LENGTH) return undefined;
  return name;
}

/** The display name `state` holds for `projectKey`, if any. */
export function storedProjectName(state: SessionUiState, projectKey: string): string | undefined {
  const names = state.projectNames;
  return names && hasOwn(names, projectKey) ? names[projectKey] : undefined;
}

const utf8 = new TextEncoder();

/** What one key adds to `projectOrder` as JSON: the quoted, escaped key and its comma. */
export function orderEntryBytes(key: string): number {
  return utf8.encode(JSON.stringify(key)).length + 1;
}

/** `projectOrder` as JSON: its brackets and entries, one comma fewer than entries. */
export function orderBytes(order: readonly string[]): number {
  let bytes = 1;
  for (const key of order) bytes += orderEntryBytes(key);
  return bytes;
}

export function orderFits(count: number, bytes: number): boolean {
  return count <= MAX_PROJECT_ORDER_KEYS && bytes <= PROJECT_ORDER_MAX_BYTES;
}

/** The first of `keys` that fit both limits; a key too long for the bytes left is skipped. */
export function fitProjectOrder(keys: readonly string[]): string[] {
  const kept: string[] = [];
  let bytes = 1;
  for (const key of keys) {
    if (kept.length >= MAX_PROJECT_ORDER_KEYS) break;
    const size = orderEntryBytes(key);
    if (bytes + size > PROJECT_ORDER_MAX_BYTES) continue;
    kept.push(key);
    bytes += size;
  }
  return kept;
}

/** What one name adds to `projectNames` as JSON: the quoted key, its colon, the quoted name and a comma. */
export function nameEntryBytes(key: string, name: string): number {
  return utf8.encode(JSON.stringify(key)).length + utf8.encode(JSON.stringify(name)).length + 2;
}

/** `projectNames` as JSON: its braces and entries, one comma fewer than entries. */
export function namesBytes(names: Record<string, string>): number {
  let bytes = 1;
  for (const [key, name] of Object.entries(names)) bytes += nameEntryBytes(key, name);
  return bytes;
}

export function namesFit(count: number, bytes: number): boolean {
  return count <= MAX_PROJECT_NAMES && bytes <= PROJECT_NAMES_MAX_BYTES;
}

export function emptySessionUiState(): SessionUiState {
  return { version: SESSION_UI_STATE_VERSION, revision: 0, sessions: {}, projects: {} };
}

function normalizeFamily(value: unknown): SessionUiFamilyState | null {
  if (!isPlainObject(value)) return null;
  const family: SessionUiFamilyState = {};
  if (isTimestamp(value.pinnedAt)) family.pinnedAt = value.pinnedAt;
  if (isTimestamp(value.archivedAt)) family.archivedAt = value.archivedAt;
  return family.pinnedAt === undefined && family.archivedAt === undefined ? null : family;
}

function normalizeProject(value: unknown): SessionUiProjectState | null {
  if (!isPlainObject(value) || !isTimestamp(value.pinnedAt) || !isProjectString(value.root)) return null;
  return { pinnedAt: value.pinnedAt, root: value.root };
}

/** Tolerant: returns a clean state from unknown JSON, dropping malformed entries; null if the root shape is unusable. */
export function normalizeSessionUiState(value: unknown): SessionUiState | null {
  if (!isPlainObject(value)) return null;
  // Another version may mean other rules; it is not read as this one.
  if (value.version !== undefined && value.version !== SESSION_UI_STATE_VERSION) return null;
  if (value.sessions !== undefined && !isPlainObject(value.sessions)) return null;
  if (value.projects !== undefined && !isPlainObject(value.projects)) return null;
  const state = emptySessionUiState();
  const revision = value.revision;
  if (typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0) state.revision = revision;
  for (const [id, entry] of Object.entries(value.sessions ?? {})) {
    if (!isSessionId(id)) continue;
    const family = normalizeFamily(entry);
    if (family) state.sessions[id] = family;
  }
  for (const [key, entry] of Object.entries(value.projects ?? {})) {
    if (!isProjectString(key)) continue;
    const project = normalizeProject(entry);
    if (project) state.projects[key] = project;
  }
  // Anything but an array reads as no order: it is cheap to rebuild, and no
  // reason to set pins and archive aside with a file taken for corrupt.
  if (Array.isArray(value.projectOrder)) {
    const seen = new Set<string>();
    const keys = value.projectOrder.filter((key): key is string => {
      if (!isProjectString(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const order = fitProjectOrder(keys);
    if (order.length > 0) state.projectOrder = order;
  }
  // Like the order: anything but an object reads as no names, and the first
  // ones that fit both limits are kept.
  if (isPlainObject(value.projectNames)) {
    const names: Record<string, string> = {};
    let count = 0;
    let bytes = 1;
    for (const [key, entry] of Object.entries(value.projectNames)) {
      const name = projectDisplayName(entry);
      if (!isProjectString(key) || typeof name !== "string") continue;
      const size = nameEntryBytes(key, name);
      if (!namesFit(count + 1, bytes + size)) continue;
      names[key] = name;
      count++;
      bytes += size;
    }
    if (count > 0) state.projectNames = names;
  }
  // Like the order: anything but an object reads as no reads.
  if (isPlainObject(value.readAt)) {
    const reads: Record<string, number> = {};
    for (const [id, at] of Object.entries(value.readAt)) {
      if (isSessionId(id) && isTimestamp(at)) reads[id] = at;
    }
    const capped = capReadAt(reads);
    if (Object.keys(capped).length > 0) state.readAt = capped;
  }
  return state;
}

/** `reads` with at most MAX_READ_AT_ENTRIES entries, the newest kept. */
export function capReadAt(reads: Record<string, number>): Record<string, number> {
  const entries = Object.entries(reads);
  if (entries.length <= MAX_READ_AT_ENTRIES) return reads;
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, MAX_READ_AT_ENTRIES));
}
