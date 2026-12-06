// The runner's local settings (PLAN §7.4): what the orchestrator may use on
// this PC. Only the remote PC changes them (`pi2web-runner pair`, `folders`,
// `pause`, `sandbox`, `approvals`), never the orchestrator: the allowed
// folders, whether sessions run in the sandbox and ask before risky tool calls
// (both on from the start), the folders the sandbox grants besides the project
// and whether tools outside it are asked about (T12.3/4), and remote
// maintenance (off from the start).
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { readJsonFile, writeJsonFile } from "@pi2web/remote-tls";
import { MAX_SANDBOX_FOLDERS, type SandboxGrants } from "@pi2web/bridge";
import { LIMITS } from "@pi2web/remote-protocol";
import { z } from "zod";

const AbsolutePath = z.string().refine((path) => isAbsolute(path) && !path.includes("\0"));

export const SettingsSchema = z.strictObject({
  version: z.literal(1),
  folders: z.array(AbsolutePath).max(LIMITS.folders),
  sandbox: z.boolean(),
  approvals: z.boolean(),
  /** Granted to every sandboxed session here besides its project, as Settings › Sandbox does on the server. */
  sandboxFolders: z.array(z.strictObject({ path: AbsolutePath, access: z.enum(["read", "write"]) })).max(MAX_SANDBOX_FOLDERS).optional(),
  /** Tools outside the sandbox (other extensions', MCP): asked about (the default) or run unasked (T8.1/1). */
  outsideTools: z.enum(["ask", "allow"]).optional(),
  maintenance: z.boolean(),
  paused: z.boolean(),
  maxSessions: z.number().int().min(1).max(64),
});
export type RunnerSettings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: RunnerSettings = { version: 1, folders: [], sandbox: true, approvals: true, maintenance: false, paused: false, maxSessions: 8 };

/** What a session's bridge is told when it sets its sandbox up (`hidden` comes from the runner). */
export function sandboxGrants(settings: RunnerSettings): Omit<SandboxGrants, "hidden"> {
  return { folders: settings.sandboxFolders ?? [], outsideTools: settings.outsideTools ?? "ask" };
}

/** `P2W_RUNNER_DIR`, else the platform's config folder. */
export function runnerDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const set = env.P2W_RUNNER_DIR?.trim();
  if (set) return set;
  const home = env.HOME || homedir();
  if (platform === "darwin") return join(home, "Library", "Application Support", "pi2web-runner");
  const config = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, ".config");
  return join(config, "pi2web-runner");
}

const file = (dir: string) => join(dir, "runner.json");

export class SettingsError extends Error {
  override name = "SettingsError";
}

/** Missing: the defaults. Present but unusable: an error, never silently the defaults (they might allow more). */
export function readSettings(dir: string): RunnerSettings {
  try {
    return readJsonFile(file(dir), SettingsSchema) ?? DEFAULT_SETTINGS;
  } catch (error) {
    throw new SettingsError(error instanceof Error ? `${error.message} Fix or remove it.` : `${file(dir)} cannot be read.`);
  }
}

export function writeSettings(dir: string, settings: RunnerSettings): void {
  writeJsonFile(file(dir), SettingsSchema.parse(settings));
}

export function updateSettings(dir: string, change: (settings: RunnerSettings) => RunnerSettings): RunnerSettings {
  const next = change(readSettings(dir));
  writeSettings(dir, next);
  return next;
}

/** pi's agent folder, as pi finds it. */
export function agentDir(env: NodeJS.ProcessEnv): string {
  const home = env.HOME ?? "/";
  const set = env.PI_CODING_AGENT_DIR;
  if (!set) return join(home, ".pi", "agent");
  return set === "~" ? home : set.startsWith("~/") ? join(home, set.slice(2)) : set;
}
