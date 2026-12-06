// Which sandbox choice a new session starts from: the innermost listed project
// holding its folder (Settings › Sandbox), else off. The page shows it in the
// composer; the server applies it to a new session that names no choice, so
// a client that leaves the sandbox out does not start without it (T8.1/11).

/** A session's choice. */
export interface SandboxChoice {
  enabled: boolean;
  network: boolean;
}

export interface ProjectSandboxChoice extends SandboxChoice {
  path: string;
}

export const SANDBOX_CHOICE_OFF: SandboxChoice = { enabled: false, network: true };

const trimSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

/** True when `path` is `dir` or inside it. */
export function withinFolder(path: string, dir: string): boolean {
  const p = trimSlash(path);
  const d = trimSlash(dir);
  return p === d || p.startsWith(d === "/" ? "/" : `${d}/`);
}

/** The choice of the innermost project holding `cwd`, else off. */
export function projectSandbox(projects: readonly ProjectSandboxChoice[] | null | undefined, cwd: string | null | undefined): SandboxChoice {
  if (!projects || !cwd) return SANDBOX_CHOICE_OFF;
  const match = projects.filter((project) => withinFolder(cwd, project.path)).sort((a, b) => b.path.length - a.path.length)[0];
  return match ? { enabled: match.enabled, network: match.network } : SANDBOX_CHOICE_OFF;
}
