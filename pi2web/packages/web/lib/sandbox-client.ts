// The session sandbox in the browser (T8.1): Settings › Sandbox's file
// (GET/PUT /api/sandbox/settings), a session's choice (get_sandbox and
// set_sandbox, the session detail's `sandbox`), and the rules the page shows:
// which project choice a new session starts from, and which granted folders
// deserve a warning.
import { readJsonOrThrow } from "./fetch-json";

/** A session's choice. */
export interface SandboxChoice {
  enabled: boolean;
  network: boolean;
}

/** What the bridge says about a session's sandbox; `state` is unknown until pi runs the session. */
export interface SandboxStatus extends SandboxChoice {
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
}

export interface SandboxSettingsResponse {
  settings: SandboxSettings;
  home: string;
  available: { ok: boolean; reason?: string };
  unreadable?: boolean;
}

export const SANDBOX_OFF: SandboxStatus = { enabled: false, network: true, state: "off" };

export async function fetchSandboxSettings(signal?: AbortSignal): Promise<SandboxSettingsResponse> {
  return readJsonOrThrow<SandboxSettingsResponse>(await fetch("/api/sandbox/settings", { cache: "no-store", signal }));
}

export async function saveSandboxSettings(settings: SandboxSettings): Promise<SandboxSettingsResponse> {
  const response = await fetch("/api/sandbox/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ settings }),
  });
  return readJsonOrThrow<SandboxSettingsResponse>(response);
}

const trimSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

/** True when `path` is `dir` or inside it. */
export function within(path: string, dir: string): boolean {
  const p = trimSlash(path);
  const d = trimSlash(dir);
  return p === d || p.startsWith(d === "/" ? "/" : `${d}/`);
}

/** The choice a new session in `cwd` starts from: its project's (the innermost one holding it), else off. */
export function projectSandbox(settings: SandboxSettings | null | undefined, cwd: string | null | undefined): SandboxChoice {
  if (!settings || !cwd) return { enabled: false, network: true };
  const match = settings.projects
    .filter((project) => within(cwd, project.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  return match ? { enabled: match.enabled, network: match.network } : { enabled: false, network: true };
}

/** `settings` with `cwd`'s project choice set to `choice` (one entry per project). */
export function withProjectSandbox(settings: SandboxSettings, cwd: string, choice: SandboxChoice): SandboxSettings {
  const path = trimSlash(cwd);
  const projects = settings.projects.filter((project) => project.path !== path);
  return { ...settings, projects: [...projects, { path, enabled: choice.enabled, network: choice.network }] };
}

export type FolderWarning = "home" | "startFiles" | "sockets" | "system";

const SOCKET_FOLDERS = ["/run", "/var/run", "/private/var/run"];
const SYSTEM_FOLDERS = ["/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/boot", "/System", "/Library", "/Applications"];

/**
 * Why a granted folder weakens the sandbox, if it does: the home (or above it)
 * shows private files; written, it lets commands change files that run later
 * outside the sandbox; a folder of service sockets (Docker's among them) is a
 * way out; a system folder written changes what every program runs.
 */
export function folderWarning(folder: Pick<GrantedFolder, "path" | "access">, home: string): FolderWarning | undefined {
  const path = trimSlash(folder.path.trim());
  if (!path.startsWith("/")) return undefined;
  if (SOCKET_FOLDERS.some((dir) => within(path, dir) || within(dir, path)) || /docker|podman|containerd/i.test(path)) return "sockets";
  const holdsHome = home !== "" && within(home, path);
  if (folder.access === "write" && (holdsHome || within(path, `${trimSlash(home)}/.config`) || within(path, `${trimSlash(home)}/.local`))) return "startFiles";
  if (folder.access === "write" && SYSTEM_FOLDERS.some((dir) => within(path, dir) || within(dir, path))) return "system";
  if (holdsHome) return "home";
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
  };
}
