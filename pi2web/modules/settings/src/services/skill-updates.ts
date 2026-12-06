// Whether an installed skill has a newer version, and the skills CLI arguments
// that update it (Pi Web's lib/skill-updates.ts). A global skill compares its
// folder's Git tree hash with GitHub's; a project skill its hash with skills.sh.
// When GitHub limits the API, the hash comes from a git fetch, as in Pi Web
// (skill-git-check.ts); if that fails too, the limit is reported with how to lift it (GITHUB_TOKEN).
import type { SkillInstallInfo, SkillUpdateResult } from "../models/skill-types.ts";
import { gitTreeHash } from "./skill-git-check.ts";

const CHECK_TIMEOUT_MS = 15_000;
export const SKILLS_SH = "https://skills.sh";

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

interface CheckOptions {
  fetcher?: Fetcher;
  skillsApiBase?: string;
  githubToken?: string;
  /** The tree hash through git when GitHub limits its API; tests answer it. */
  gitTreeHash?: (source: string, ref: string, folder: string) => Promise<string>;
}

interface GitHubTreeEntry {
  path?: unknown;
  type?: unknown;
  sha?: unknown;
}

interface GitHubTreeResponse {
  sha?: unknown;
  tree?: unknown;
}

interface SnapshotResponse {
  hash?: unknown;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

/**
 * The skills CLI arguments that install the newest version of an installed
 * skill: the source after `--` (S8). Undefined for a name the CLI could read
 * as an option.
 */
export function buildSkillUpdateArgs(install: SkillInstallInfo): string[] | undefined {
  const name = skillNameFromPackage(install.package);
  if (!/^[\w.:-]+$/.test(name) || name.startsWith("-")) return undefined;
  const folder = skillFolder(install.skillPath ?? "");
  const source = folder ? `${install.source}/${folder}` : install.source;
  const ref = install.ref ? `#${encodeURIComponent(install.ref)}` : "";
  return ["add", "--skill", name, "-y", "--agent", "pi", ...(install.scope === "global" ? ["-g"] : []), "--", `${source}${ref}`];
}

function skillSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function skillNameFromPackage(pkg: string): string {
  const at = pkg.lastIndexOf("@");
  return at >= 0 ? pkg.slice(at + 1) : pkg;
}

function skillFolder(skillPath: string): string {
  let folder = skillPath.replace(/\\/g, "/");
  if (folder.toLowerCase().endsWith("/skill.md")) folder = folder.slice(0, -9);
  else if (folder.toLowerCase().endsWith("skill.md")) folder = folder.slice(0, -8);
  return folder.replace(/\/$/, "");
}

function result(
  install: SkillInstallInfo,
  state: SkillUpdateResult["state"],
  latestVersion?: string,
  message?: string,
): SkillUpdateResult {
  return {
    package: install.package,
    scope: install.scope,
    state,
    currentVersion: install.versionHash,
    latestVersion,
    message,
  };
}

async function fetchJson(
  url: string,
  fetcher: Fetcher,
  headers?: Record<string, string>,
): Promise<unknown> {
  const response = await fetcher(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  if (!response.ok) throw new HttpError(response.status);
  return response.json();
}

async function checkGlobalSkill(
  install: SkillInstallInfo,
  options: Required<Pick<CheckOptions, "fetcher">> & CheckOptions,
): Promise<SkillUpdateResult> {
  const ref = install.ref || "HEAD";
  const url = `https://api.github.com/repos/${install.source}/git/trees/${encodeURIComponent(ref)}?recursive=1`;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "pi2web",
  };
  if (options.githubToken) headers.Authorization = `Bearer ${options.githubToken}`;
  const folder = skillFolder(install.skillPath ?? "");
  let latestVersion: string | undefined;

  try {
    const raw = (await fetchJson(url, options.fetcher, headers)) as GitHubTreeResponse;
    latestVersion = typeof raw.sha === "string" && !folder ? raw.sha : undefined;

    if (folder && Array.isArray(raw.tree)) {
      const entry = (raw.tree as GitHubTreeEntry[]).find(
        (item) => item.type === "tree" && item.path === folder,
      );
      if (entry && typeof entry.sha === "string") latestVersion = entry.sha;
    }
  } catch (error) {
    if (!(error instanceof HttpError) || ![401, 403, 429].includes(error.status)) throw error;
    latestVersion = await (options.gitTreeHash ?? gitTreeHash)(install.source, ref, folder).catch(() => undefined);
    if (!latestVersion) return result(install, "error", undefined, "GitHub limited the check; set GITHUB_TOKEN for Pi2Web to raise the limit.");
  }

  if (!latestVersion) {
    return result(install, "error", undefined, "Remote skill path was not found.");
  }
  return result(
    install,
    latestVersion === install.versionHash ? "up-to-date" : "update-available",
    latestVersion,
  );
}

async function checkProjectSkill(
  install: SkillInstallInfo,
  options: Required<Pick<CheckOptions, "fetcher" | "skillsApiBase">> & CheckOptions,
): Promise<SkillUpdateResult> {
  const [owner = "", repo = ""] = install.source.split("/");
  const name = skillSlug(skillNameFromPackage(install.package));
  const url = `${options.skillsApiBase}/api/download/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(name)}`;
  const raw = (await fetchJson(url, options.fetcher)) as SnapshotResponse;
  const latestVersion = typeof raw.hash === "string" ? raw.hash : undefined;
  if (!latestVersion) {
    return result(install, "error", undefined, "skills.sh did not return a version hash.");
  }
  return result(
    install,
    latestVersion === install.versionHash ? "up-to-date" : "update-available",
    latestVersion,
  );
}

export async function checkSkillUpdate(
  install: SkillInstallInfo,
  options: CheckOptions = {},
): Promise<SkillUpdateResult> {
  if (!install.canCheckForUpdates || !install.versionHash || !install.skillPath) {
    return result(install, "unsupported", undefined, "This lock entry cannot be checked automatically.");
  }

  const resolvedOptions = {
    ...options,
    fetcher: options.fetcher ?? fetch,
    skillsApiBase: options.skillsApiBase ?? SKILLS_SH,
  };

  try {
    return install.scope === "global"
      ? await checkGlobalSkill(install, resolvedOptions)
      : await checkProjectSkill(install, resolvedOptions);
  } catch (error) {
    return result(
      install,
      "error",
      undefined,
      error instanceof HttpError ? `The check answered ${error.message}.` : "The check could not reach its source.",
    );
  }
}

export async function checkSkillUpdates(
  installs: SkillInstallInfo[],
  options: CheckOptions = {},
): Promise<SkillUpdateResult[]> {
  const fetcher = options.fetcher ?? fetch;
  const requests = new Map<string, Promise<Response>>();
  const cachedFetcher: Fetcher = async (input, init) => {
    let request = requests.get(input);
    if (!request) {
      request = fetcher(input, init);
      requests.set(input, request);
    }
    return (await request).clone();
  };

  return Promise.all(
    installs.map((install) => checkSkillUpdate(install, {
      ...options,
      fetcher: cachedFetcher,
    })),
  );
}
