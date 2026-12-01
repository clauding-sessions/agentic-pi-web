// The sidebar UI state's changes (`ui-state.ts` has the types and limits): one
// request applied to a state, as the server stores it and the client shows it
// before the answer comes.
import {
  MAX_SESSION_UI_IDS_PER_REQUEST,
  hasOwn,
  orderEntryBytes,
  orderBytes,
  orderFits,
  fitProjectOrder,
  namesBytes,
  namesFit,
  capReadAt,
  projectDisplayName,
  type SessionUiState,
  type SessionUiFamilyState,
  type SessionUiProjectState,
  type SessionUiStateRequest,
  type SessionUiFlagsSnapshot,
  type ProjectMovePosition,
} from "./ui-state.ts";

function sameFamily(a: SessionUiFamilyState | undefined, b: SessionUiFamilyState): boolean {
  return a?.pinnedAt === b.pinnedAt && a?.archivedAt === b.archivedAt;
}

/** Stores `next` for `id` (an empty entry is removed) and says whether that changed anything. */
function writeFamily(sessions: Record<string, SessionUiFamilyState>, id: string, next: SessionUiFamilyState): boolean {
  const previous = hasOwn(sessions, id) ? sessions[id] : undefined;
  const empty = next.pinnedAt === undefined && next.archivedAt === undefined;
  if (empty) {
    if (!previous) return false;
    Reflect.deleteProperty(sessions, id);
    return true;
  }
  if (sameFamily(previous, next)) return false;
  sessions[id] = next;
  return true;
}

function nextFamily(
  previous: SessionUiFamilyState | undefined,
  request: Extract<SessionUiStateRequest, { action: "set" }>,
  now: number,
): SessionUiFamilyState {
  const next: SessionUiFamilyState = { ...previous };
  if ("pinned" in request) {
    if (!request.pinned) {
      delete next.pinnedAt;
    } else if (next.pinnedAt === undefined || next.archivedAt !== undefined) {
      // Pin and archive exclude each other: pinning an archived family restores it.
      next.pinnedAt = now;
      delete next.archivedAt;
    }
    return next;
  }
  if (request.archived) {
    // Archiving again refreshes the time, so a family that came back with new activity can be archived again.
    next.archivedAt = now;
    delete next.pinnedAt;
  } else {
    delete next.archivedAt;
  }
  return next;
}

function copyState(state: SessionUiState): SessionUiState {
  const sessions: Record<string, SessionUiFamilyState> = {};
  for (const [id, entry] of Object.entries(state.sessions)) sessions[id] = { ...entry };
  const projects: Record<string, SessionUiProjectState> = {};
  for (const [key, entry] of Object.entries(state.projects)) projects[key] = { ...entry };
  const copy: SessionUiState = { ...state, sessions, projects };
  // Only when present: an explicit undefined would not equal an absent field.
  if (state.projectOrder) copy.projectOrder = [...state.projectOrder];
  if (state.projectNames) copy.projectNames = { ...state.projectNames };
  if (state.readAt) copy.readAt = { ...state.readAt };
  return copy;
}

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

/** Stores `order` (an empty one removes the field) and says whether that changed anything. */
function writeProjectOrder(state: SessionUiState, order: string[]): boolean {
  if (sameOrder(state.projectOrder ?? [], order)) return false;
  if (order.length === 0) delete state.projectOrder;
  else state.projectOrder = order;
  return true;
}

/**
 * Stores `name` for `key` (null removes it; no names left removes the field)
 * and says whether that changed anything. A name that would take the names
 * past either limit is not stored: no other project's name is pushed out.
 */
function writeProjectName(state: SessionUiState, key: string, name: string | null): boolean {
  const names = { ...state.projectNames };
  const previous = hasOwn(names, key) ? names[key] : undefined;
  if (previous === (name ?? undefined)) return false;
  if (name === null) {
    Reflect.deleteProperty(names, key);
  } else {
    names[key] = name;
    if (!namesFit(Object.keys(names).length, namesBytes(names))) return false;
  }
  if (Object.keys(names).length === 0) delete state.projectNames;
  else state.projectNames = names;
  return true;
}

/** `keys` that `order` lacks, each once, in their order. */
function missingProjectKeys(order: readonly string[], keys: readonly string[]): string[] {
  const present = new Set(order);
  const missing: string[] = [];
  for (const key of keys) {
    if (present.has(key)) continue;
    present.add(key);
    missing.push(key);
  }
  return missing;
}

/**
 * "add-projects": the keys `order` lacks go in front, in their order. Nothing
 * is pushed out, so adding stays idempotent. When not all of them fit, the
 * last ones that do are added: those render right above the saved keys, so
 * the ones left out (unsaved, and unsaved keys render first in their band)
 * keep their place on screen.
 */
function withProjectsAdded(order: readonly string[], keys: readonly string[]): string[] {
  const missing = missingProjectKeys(order, keys);
  let count = order.length;
  let bytes = orderBytes(order);
  let first = missing.length;
  while (first > 0) {
    const size = orderEntryBytes(missing[first - 1] as string);
    if (!orderFits(count + 1, bytes + size)) break;
    count++;
    bytes += size;
    first--;
  }
  return [...missing.slice(first), ...order];
}

/**
 * `key` right before or after `anchor`. A missing anchor goes to the top
 * first, which is where an unsaved project renders.
 */
function withProjectMoved(order: readonly string[], key: string, anchor: string, position: ProjectMovePosition): string[] {
  const list = order.filter((item) => item !== key);
  if (!list.includes(anchor)) list.unshift(anchor);
  const index = list.indexOf(anchor);
  list.splice(position === "before" ? index : index + 1, 0, key);
  return list;
}

/**
 * Where a project goes when it changes band, next to the boundary: a pin at
 * the bottom of the pinned band (after the last pinned key), an unpin at the
 * top of the others (before the first key not pinned). `pinned` holds the
 * pinned projects after the change.
 */
function withProjectRebanded(order: readonly string[], key: string, pinned: Record<string, SessionUiProjectState>, nowPinned: boolean): string[] {
  const list = order.filter((item) => item !== key);
  let index: number;
  if (nowPinned) {
    index = 0;
    list.forEach((item, position) => {
      if (hasOwn(pinned, item)) index = position + 1;
    });
  } else {
    index = list.findIndex((item) => !hasOwn(pinned, item));
    if (index < 0) index = list.length;
  }
  list.splice(index, 0, key);
  return list;
}

/**
 * `order` within both limits: keys the request does not name go from the end
 * first; if the named ones alone are too many, the first of them that fit stay.
 */
function capProjectOrder(order: string[], keep: ReadonlySet<string>): string[] {
  let count = order.length;
  let bytes = orderBytes(order);
  if (orderFits(count, bytes)) return order;
  const dropped = new Set<number>();
  for (let index = order.length - 1; index >= 0 && !orderFits(count, bytes); index--) {
    const key = order[index] as string;
    if (keep.has(key)) continue;
    dropped.add(index);
    count--;
    bytes -= orderEntryBytes(key);
  }
  const kept = order.filter((_, index) => !dropped.has(index));
  return orderFits(count, bytes) ? kept : fitProjectOrder(kept);
}

/**
 * Pure. Returns a NEW state (never mutates input) and whether anything changed. Does NOT touch revision.
 * The project order never depends on `now`, and its requests are relative
 * (keys added if missing, one key placed next to one anchor), so a replay or
 * another window's write in between gives the same placements.
 */
export function applySessionUiStateRequest(
  state: SessionUiState,
  request: SessionUiStateRequest,
  now: number,
): { state: SessionUiState; changed: boolean } {
  const next = copyState(state);
  let changed = false;
  switch (request.action) {
    case "set":
      for (const id of request.ids) {
        const previous = hasOwn(next.sessions, id) ? next.sessions[id] : undefined;
        if (writeFamily(next.sessions, id, nextFamily(previous, request, now))) changed = true;
      }
      break;
    case "restore":
      for (const entry of request.entries) {
        const family: SessionUiFamilyState = {};
        if (entry.pinnedAt !== null) family.pinnedAt = entry.pinnedAt;
        if (entry.archivedAt !== null) family.archivedAt = entry.archivedAt;
        if (writeFamily(next.sessions, entry.id, family)) changed = true;
      }
      break;
    case "pin-project": {
      const { projectKey, root } = request;
      const previous = hasOwn(next.projects, projectKey) ? next.projects[projectKey] : undefined;
      if (request.pinned) {
        if (previous?.root !== root) {
          next.projects[projectKey] = { pinnedAt: now, root };
          changed = true;
        }
      } else if (previous) {
        Reflect.deleteProperty(next.projects, projectKey);
        changed = true;
      }
      // A project that changes band gets a saved place next to the boundary
      // (a new root for a pinned project is no change of band), never at the
      // cost of another key: a full list leaves a project it lacks unsaved.
      const rebanded = request.pinned ? previous === undefined : previous !== undefined;
      if (rebanded && next.projectOrder) {
        const order = withProjectRebanded(next.projectOrder, projectKey, next.projects, request.pinned);
        if (orderFits(order.length, orderBytes(order)) && writeProjectOrder(next, order)) changed = true;
      }
      break;
    }
    case "add-projects":
      if (writeProjectOrder(next, withProjectsAdded(next.projectOrder ?? [], request.keys))) changed = true;
      break;
    case "move-project": {
      const { projectKey, anchorKey, position, add } = request;
      const order = next.projectOrder ?? [];
      const moved = withProjectMoved([...missingProjectKeys(order, add), ...order], projectKey, anchorKey, position);
      const named = new Set([projectKey, anchorKey, ...add]);
      if (writeProjectOrder(next, capProjectOrder(moved, named))) changed = true;
      break;
    }
    case "rename-project": {
      // A parsed request's name is clean already; the client's optimistic
      // copy goes through the same rule, so a name the server refuses changes nothing.
      const name = projectDisplayName(request.name);
      if (name !== undefined && writeProjectName(next, request.projectKey, name)) changed = true;
      break;
    }
    case "read": {
      // Never back in time: a read replayed late, or a clock that stepped back, keeps the later one.
      const reads = { ...next.readAt };
      for (const id of request.ids) {
        const previous = hasOwn(reads, id) ? reads[id] : undefined;
        if (previous !== undefined && previous >= now) continue;
        reads[id] = now;
        changed = true;
      }
      if (changed) next.readAt = capReadAt(reads);
      break;
    }
  }
  return { state: next, changed };
}

/**
 * `items` in slices of at most `size` (a request's limit), in order. A change
 * to more families than one request may carry ("Archive sessions older than 7
 * days" in a busy project, and its Undo) is sent as several requests.
 */
export function chunkForSessionUiRequests<T>(items: readonly T[], size = MAX_SESSION_UI_IDS_PER_REQUEST): T[][] {
  const step = Math.max(1, Math.floor(size));
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += step) chunks.push(items.slice(start, start + step));
  return chunks;
}

/** Snapshot of the current flags for undo; each id once, in the order given. */
export function snapshotSessionUiFlags(state: SessionUiState, ids: readonly string[]): SessionUiFlagsSnapshot[] {
  const seen = new Set<string>();
  const snapshot: SessionUiFlagsSnapshot[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = hasOwn(state.sessions, id) ? state.sessions[id] : undefined;
    snapshot.push({ id, pinnedAt: entry?.pinnedAt ?? null, archivedAt: entry?.archivedAt ?? null });
  }
  return snapshot;
}
