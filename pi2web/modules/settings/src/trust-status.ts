// A folder's project trust as pi decides it (pi's docs/security.md, "Project
// trust"), read from pi's documented files: whether the folder holds
// resources that need trust, and the nearest decision in
// `<agent dir>/trust.json`. Read only; pi writes that file (see routes.ts).
import { existsSync } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export interface ProjectTrustStatus {
  requiresTrust: boolean;
  trusted: boolean;
  decision: boolean | null;
  decisionPath?: string;
  inherited: boolean;
  decisionError?: string;
}

// pi's TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES, under the folder's `.pi`.
const TRUST_REQUIRING_RESOURCES = ["settings.json", "mcp.json", "extensions", "skills", "prompts", "themes", "SYSTEM.md", "APPEND_SYSTEM.md"];
const TRUST_FILE_MAX_BYTES = 1024 * 1024;

/** A failure reading trust.json; its message names no more than the file. */
export class TrustFileError extends Error {}

async function canonical(path: string): Promise<string> {
  const resolved = resolve(path);
  return realpath(resolved).catch(() => resolved);
}

/**
 * pi's `hasTrustRequiringProjectResources`: one of those entries in the
 * folder's `.pi`, or a `.agents/skills` in it or a folder above it (the
 * user's own `~/.agents/skills` does not count).
 */
export async function requiresTrust(cwd: string, home: string): Promise<boolean> {
  const userSkills = join(await canonical(home), ".agents", "skills");
  let dir = await canonical(cwd);
  if (TRUST_REQUIRING_RESOURCES.some((entry) => existsSync(join(dir, ".pi", entry)))) return true;
  for (;;) {
    const skills = join(dir, ".agents", "skills");
    if (skills !== userSkills && existsSync(skills)) return true;
    if (dirname(dir) === dir) return false;
    dir = dirname(dir);
  }
}

/** trust.json as pi reads it: an object of `true`/`false`/`null`; missing is empty. */
export async function readTrustFile(agentDir: string): Promise<Record<string, boolean | null>> {
  const path = join(agentDir, "trust.json");
  let text: string;
  try {
    const handle = await open(path, "r");
    try {
      const { size } = await handle.stat();
      if (size > TRUST_FILE_MAX_BYTES) throw new TrustFileError("trust.json is too large");
      text = await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    if (error instanceof TrustFileError) throw error;
    throw new TrustFileError("trust.json cannot be read");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    // pi may be rewriting it right now; the caller says so and the user retries.
    throw new TrustFileError("trust.json is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new TrustFileError("trust.json is not an object");
  const data: Record<string, boolean | null> = Object.create(null) as Record<string, boolean | null>;
  for (const [key, value] of Object.entries(parsed)) {
    if (value !== true && value !== false && value !== null) throw new TrustFileError("trust.json holds a value that is not true, false or null");
    data[key] = value;
  }
  return data;
}

/** The decision recorded for the folder or its nearest ancestor. */
async function nearestDecision(cwd: string, agentDir: string): Promise<{ path: string; decision: boolean } | null> {
  const data = await readTrustFile(agentDir);
  for (let dir = await canonical(cwd); ; dir = dirname(dir)) {
    const value = data[dir];
    if (value === true || value === false) return { path: dir, decision: value };
    if (dirname(dir) === dir) return null;
  }
}

/**
 * Whether the folder needs trust, is trusted, and which decision says so. A
 * folder that needs none is trusted unless a decision says otherwise (as pi
 * resolves it); for such a folder an unreadable trust.json is reported in
 * `decisionError`, not thrown. For one that needs trust, it throws.
 */
export async function projectTrustStatus(cwd: string, agentDir: string, home: string): Promise<ProjectTrustStatus> {
  const needs = await requiresTrust(cwd, home);
  const real = await canonical(cwd);
  const describe = (entry: { path: string; decision: boolean } | null) =>
    entry ? { decision: entry.decision, decisionPath: entry.path, inherited: entry.path !== real } : { decision: null, inherited: false };
  if (!needs) {
    try {
      const entry = await nearestDecision(cwd, agentDir);
      return { requiresTrust: false, trusted: entry?.decision ?? true, ...describe(entry) };
    } catch (error) {
      return { requiresTrust: false, trusted: true, decision: null, inherited: false, decisionError: (error as Error).message };
    }
  }
  const entry = await nearestDecision(cwd, agentDir);
  return { requiresTrust: true, trusted: entry?.decision === true, ...describe(entry) };
}
