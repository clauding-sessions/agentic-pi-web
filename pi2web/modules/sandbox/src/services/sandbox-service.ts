// The sandbox's settings and what every running pi's bridge is told: the
// folders a sandboxed session's tools may reach besides the project (patterns
// expanded) and the sensitive places freed in them.
import { MAX_SANDBOX_FOLDERS, TO_BRIDGE, type SandboxGrants } from "@pi2web/bridge";
import { linkedWorktreeGitDir } from "@pi2web/git";
import { findLauncher } from "@pi2web/sandbox";
import type { ProcessManager, SessionProcess } from "@pi2web/server";
import { isGlob } from "@pi2web/shared/path-glob";
import { projectSandbox, type SandboxChoice } from "@pi2web/shared/sandbox-project";
import { z } from "zod";
import { foldersFor, type SandboxSettings, type SandboxStore } from "../models/sandbox-store.ts";
import { expandPattern, freedPlaces } from "./grant-patterns.ts";
import { existingSensitivePlaces, sensitivePlaces, toolFolderSuggestions } from "./sandbox-places.ts";

/** A new session's choice when its project's cannot be read: on, so an unreadable file never starts one without it. */
const UNREADABLE_CHOICE: SandboxChoice = { enabled: true, network: true };

/** The project choice a new session in `cwd` starts from when the client names none (T8.1/11). */
export async function projectChoice(store: SandboxStore, cwd: string): Promise<SandboxChoice> {
  const { settings, unreadable } = await store.read();
  return unreadable ? UNREADABLE_CHOICE : projectSandbox(settings.projects, cwd);
}

/** Each running sandbox probes again; a slow one does not hold the answer longer. */
const REFRESH_TIMEOUT_MS = 20_000;
const AnyStatus = z.unknown();

export class SandboxService {
  readonly #store: SandboxStore;
  readonly #processes: ProcessManager;
  readonly #home: string;
  readonly #stateDir: string;

  constructor(store: SandboxStore, processes: ProcessManager, paths: { home: string; stateDir: string }) {
    this.#store = store;
    this.#processes = processes;
    this.#home = paths.home;
    this.#stateDir = paths.stateDir;
  }

  async read() {
    const stored = await this.#store.read();
    return {
      settings: stored.settings,
      home: this.#home,
      available: availability(),
      sensitive: await existingSensitivePlaces(this.#home),
      suggestions: await toolFolderSuggestions(this.#home),
      ...(stored.unreadable ? { unreadable: true } : {}),
    };
  }

  /** Replaces the settings; running sandboxes are set up again with the new folders. */
  async replace(settings: SandboxSettings) {
    await this.#store.write(settings);
    await this.#refreshAll();
    return this.read();
  }

  /**
   * The folders for a process's own folder, never one its bridge names; the state folder stays hidden.
   * In a linked worktree (an isolated subagent's, one from the worktree picker) the main repository's
   * `.git` is writable too: git keeps the worktree's objects, refs and index there (T7.3/4).
   * Patterns are expanded on this machine, so a remote process gets only the plain paths.
   */
  async grantsFor(proc: SessionProcess): Promise<SandboxGrants> {
    const { settings } = await this.#store.read();
    const gitDir = proc.remote ? undefined : await linkedWorktreeGitDir(proc.cwd);
    const expanded = await Promise.all(
      foldersFor(settings, proc.cwd).map(async (folder) =>
        isGlob(folder.path) ? (proc.remote ? [] : (await expandPattern(folder.path)).map((path) => ({ path, access: folder.access }))) : [folder],
      ),
    );
    const freed = settings.writableSensitive ?? [];
    const places = sensitivePlaces(this.#home).map((place) => place.path);
    return {
      folders: [...expanded.flat().slice(0, MAX_SANDBOX_FOLDERS), ...(gitDir ? [{ path: gitDir, access: "write" as const }] : [])],
      hidden: [this.#stateDir],
      outsideTools: settings.outsideTools ?? "ask",
      writableSensitive: [...new Set([...freed.filter((entry) => !isGlob(entry)), ...freedPlaces(freed, places)])],
    };
  }

  /** Every connected bridge sets its sandbox up again; one that is off answers at once. */
  async #refreshAll(): Promise<void> {
    await Promise.allSettled(
      this.#processes.sessions().map((proc) => (proc.bridge?.connected ? proc.bridge.request(TO_BRIDGE.sandboxRefresh, undefined, AnyStatus, REFRESH_TIMEOUT_MS) : undefined)),
    );
  }
}

/** Whether this machine has the sandbox program; whether it starts is known only when a session tries it. */
function availability(): { ok: boolean; reason?: string } {
  if (process.platform !== "linux" && process.platform !== "darwin") return { ok: false, reason: "The sandbox runs on Linux and macOS only." };
  if (findLauncher(process.platform, process.env.PATH)) return { ok: true };
  return { ok: false, reason: process.platform === "darwin" ? "sandbox-exec was not found." : "bubblewrap (bwrap) is not installed." };
}
