// How the orchestrator names a remote PC's sessions and folders (T12.4), in
// the browser and on the server alike. A remote session's id is
// `remote.<deviceId>.<sessionId>`; a folder on the remote PC is
// `/@remote/<deviceId>/<path there>`. The UI keeps treating them as ids and
// absolute paths, so the copied components need no device parameter; the
// server routes both to the device and never joins such a path with a local
// one (threat model R8, R10).

/** Device ids as the orchestrator issues them (packages/remote-tls device-store). */
const DEVICE_ID = /^d-[\w-]{12}$/;
/** pi's session ids as the runner reports them (remote-protocol SessionIdSchema). */
const REMOTE_SESSION_ID = /^[\w.-]+$/;
/** Local session ids are at most this long (the routes' SessionIdSchema). */
const MAX_ID_CHARS = 128;

export const REMOTE_SESSION_PREFIX = "remote.";
export const REMOTE_PATH_PREFIX = "/@remote/";

export function isDeviceId(value: string): boolean {
  return DEVICE_ID.test(value);
}

export function remoteSessionId(deviceId: string, sessionId: string): string | undefined {
  const id = `${REMOTE_SESSION_PREFIX}${deviceId}.${sessionId}`;
  return isDeviceId(deviceId) && REMOTE_SESSION_ID.test(sessionId) && id.length <= MAX_ID_CHARS ? id : undefined;
}

/** The device and the runner's session id, or undefined for a local id. */
export function parseRemoteSessionId(id: string): { deviceId: string; sessionId: string } | undefined {
  if (!id.startsWith(REMOTE_SESSION_PREFIX) || id.length > MAX_ID_CHARS) return undefined;
  const rest = id.slice(REMOTE_SESSION_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot < 0) return undefined;
  const deviceId = rest.slice(0, dot);
  const sessionId = rest.slice(dot + 1);
  return isDeviceId(deviceId) && sessionId !== "" && REMOTE_SESSION_ID.test(sessionId) ? { deviceId, sessionId } : undefined;
}

export function isRemoteSessionId(id: string): boolean {
  return id.startsWith(REMOTE_SESSION_PREFIX);
}

/** `/@remote/<deviceId>` plus the absolute path on the remote PC. */
export function remotePath(deviceId: string, path: string): string {
  return `${REMOTE_PATH_PREFIX}${deviceId}${path === "/" ? "" : path}`;
}

export function isRemotePath(path: string): boolean {
  return path === REMOTE_PATH_PREFIX.slice(0, -1) || path.startsWith(REMOTE_PATH_PREFIX);
}

/**
 * The device and the absolute path on it, or undefined for a local path or a
 * malformed one (`.`/`..` segments, NUL, a device id of another form).
 */
export function parseRemotePath(path: string): { deviceId: string; path: string } | undefined {
  if (!path.startsWith(REMOTE_PATH_PREFIX) || path.includes("\0")) return undefined;
  const rest = path.slice(REMOTE_PATH_PREFIX.length);
  const slash = rest.indexOf("/");
  const deviceId = slash < 0 ? rest : rest.slice(0, slash);
  const inner = slash < 0 ? "/" : rest.slice(slash).replace(/\/+$/, "") || "/";
  if (!isDeviceId(deviceId)) return undefined;
  if (inner.split("/").some((segment) => segment === "." || segment === "..")) return undefined;
  return { deviceId, path: inner.replace(/\/{2,}/g, "/") };
}

/**
 * The project a remote folder belongs to: a worktree where Pi2Web makes them
 * (`<repo>-worktrees/<branch>`, the runner makes them nowhere else) groups
 * under its repository, as a local one does; any other folder is its own.
 * Read from the path alone, so the session list needs no request to the PC.
 */
export function remoteProjectRoot(path: string): string {
  const slash = path.lastIndexOf("/");
  const parent = path.slice(0, slash);
  if (slash <= 0 || !parent.endsWith("-worktrees") || path.length === slash + 1) return path;
  const repo = parent.slice(0, -"-worktrees".length);
  const parsed = parseRemotePath(repo);
  return parsed && parsed.path !== "/" && !repo.endsWith("/") ? repo : path;
}
