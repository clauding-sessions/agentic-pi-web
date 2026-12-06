// The session sandbox in the browser (T8.1): Settings › Sandbox's file and a
// session's choice as the page holds them, and the rules the page shows:
// which project choice a new session starts from, which sensitive places a
// granted folder holds, and which granted folders deserve a warning. The requests are in lib/api/sandbox.ts; which project
// choice a new session starts from is the rule the server applies too
// (@pi2web/shared/sandbox-project).
import { globMatches, isGlob } from "@pi2web/shared/path-glob";
import { withinFolder as within, type SandboxChoice } from "@pi2web/shared/sandbox-project";

/** A folder granted for one session only (T8.1/9). */
export interface SessionFolder {
  path: string;
  access: FolderAccess;
}

/** A session's choice as its file records it: on/off, the network, and its own folders. */
export interface SessionSandboxChoice extends SandboxChoice {
  folders?: SessionFolder[];
}

/** What the bridge says about a session's sandbox; `state` is unknown until pi runs the session. */
export interface SandboxStatus extends SessionSandboxChoice {
  state?: "off" | "on" | "unavailable";
  reason?: string;
}

export type FolderAccess = "read" | "write";

export interface GrantedFolder {
  path: string;
  access: FolderAccess;
  /** Only for sessions in this project folder; every project when left out. */
  project?: string;
}

export interface ProjectSandbox extends SandboxChoice {
  path: string;
}

export interface SandboxSettings {
  version: 1;
  folders: GrantedFolder[];
  projects: ProjectSandbox[];
  /** Tools outside the sandbox (other extensions', MCP): asked about (the default) or run unasked. */
  outsideTools?: "ask" | "allow";
  /** Sensitive places freed, by path or pattern: writable in a folder granted for writing, a socket folder reachable. */
  writableSensitive?: string[];
}

/** A place the sandbox keeps read-only in a write grant (`readOnly`) or hidden in any grant (`socket`). */
export interface SensitivePlace {
  path: string;
  kind: "readOnly" | "socket";
}

export interface SandboxSettingsResponse {
  settings: SandboxSettings;
  home: string;
  available: { ok: boolean; reason?: string };
  sensitive: SensitivePlace[];
  /** Tool folders found in the home, to grant for reading with one click. */
  suggestions: string[];
  unreadable?: boolean;
}

export const SANDBOX_OFF: SandboxStatus = { enabled: false, network: true, state: "off" };

const trimSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);


/** `settings` with `cwd`'s project choice set to `choice` (one entry per project). */
export function withProjectSandbox(settings: SandboxSettings, cwd: string, choice: SandboxChoice): SandboxSettings {
  const path = trimSlash(cwd);
  const projects = settings.projects.filter((project) => project.path !== path);
  return { ...settings, projects: [...projects, { path, enabled: choice.enabled, network: choice.network }] };
}

export type FolderWarning = "home" | "startFiles" | "sockets" | "system";

const SOCKET_FOLDERS = ["/run", "/var/run", "/private/var/run"];
const SYSTEM_FOLDERS = ["/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/boot", "/System", "/Library", "/Applications"];

/** Whether an entry of `freed` names or matches `path`. */
const isFreed = (freed: readonly string[], path: string) => freed.some((entry) => (isGlob(entry) ? globMatches(entry, path) : trimSlash(entry) === path));

/** The sensitive places the settings free, by path or pattern. */
export function freedPlaces(settings: Pick<SandboxSettings, "writableSensitive">, sensitive: readonly SensitivePlace[]): SensitivePlace[] {
  return sensitive.filter((place) => isFreed(settings.writableSensitive ?? [], place.path));
}

/** The sensitive places a granted folder holds: read-only ones only when it is granted for writing. */
export function placesIn(folder: Pick<GrantedFolder, "path" | "access">, sensitive: readonly SensitivePlace[]): SensitivePlace[] {
  const path = trimSlash(folder.path.trim());
  if (!path.startsWith("/") || isGlob(path)) return [];
  return sensitive.filter((place) => within(place.path, path) && (place.kind === "socket" || folder.access === "write"));
}

/**
 * Why a granted folder weakens the sandbox, if it does: one inside a folder of
 * service sockets (Docker's among them) is a way out; so is one holding such a
 * folder or a start file the user freed (`freed`), since the sandbox keeps
 * them hidden or read-only otherwise; a system folder written changes what
 * every program runs; the home (or above it) shows private files.
 */
export function folderWarning(folder: Pick<GrantedFolder, "path" | "access">, home: string, freed: readonly SensitivePlace[] = []): FolderWarning | undefined {
  const path = trimSlash(folder.path.trim());
  if (!path.startsWith("/")) return undefined;
  const holdsFreed = (kind: SensitivePlace["kind"]) => placesIn(folder, freed).some((place) => place.kind === kind);
  if (SOCKET_FOLDERS.some((dir) => within(path, dir)) || /docker|podman|containerd/i.test(path) || holdsFreed("socket")) return "sockets";
  if (holdsFreed("readOnly")) return "startFiles";
  if (folder.access === "write" && SYSTEM_FOLDERS.some((dir) => within(path, dir) || within(dir, path))) return "system";
  if (home !== "" && within(home, path)) return "home";
  return undefined;
}

/** What the server gets: trimmed paths without trailing slashes, no empty project. */
export function cleanedSandboxSettings(settings: SandboxSettings): SandboxSettings {
  return {
    version: 1,
    folders: settings.folders.map(({ path, access, project }) => ({
      path: trimSlash(path.trim()),
      access,
      ...(project?.trim() ? { project: trimSlash(project.trim()) } : {}),
    })),
    projects: settings.projects.map(({ path, enabled, network }) => ({ path: trimSlash(path.trim()), enabled, network })),
    ...(settings.outsideTools === "allow" ? { outsideTools: "allow" as const } : {}),
    ...(settings.writableSensitive?.length ? { writableSensitive: [...new Set(settings.writableSensitive.map((path) => trimSlash(path.trim())).filter(Boolean))] } : {}),
  };
}
