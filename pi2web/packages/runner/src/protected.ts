// Folders the orchestrator never reaches through the file tree, even when an
// allowed folder holds them (`--folder ~`): the runner's own (device key,
// audit), its installation, pi's agent folder (auth.json, sessions of other
// folders) and the user's key folders. The sandbox hides them from sessions
// (session.ts); this keeps the file tree, file reads and Git from handing
// them over.
import { join, resolve } from "node:path";
import { isWithin } from "@pi2web/files";
import { agentDir } from "./settings.ts";

export interface ProtectedInput {
  /** The runner's folder. */
  dir: string;
  env: NodeJS.ProcessEnv;
  /** The installed copy's folder, when the runner runs from one. */
  installHome?: string | undefined;
}

/** Absolute folders, links not resolved (the file scope resolves them on each check). */
export function protectedFolders({ dir, env, installHome }: ProtectedInput): string[] {
  const home = env.HOME ?? "/";
  const out = [resolve(dir), agentDir(env), join(home, ".ssh"), join(home, ".gnupg")];
  if (installHome) out.push(resolve(installHome));
  const sessionDir = env.PI_CODING_AGENT_SESSION_DIR;
  if (sessionDir?.startsWith("/")) out.push(sessionDir);
  return [...new Set(out.filter((path) => path.startsWith("/")))];
}

/** The protected folders an allowed folder holds: what pairing warns about. */
export function heldProtected(folders: readonly string[], protectedDirs: readonly string[]): string[] {
  return protectedDirs.filter((dir) => folders.some((folder) => isWithin(dir, folder)));
}
