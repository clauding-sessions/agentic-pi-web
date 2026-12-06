// The session sandbox inside pi (T8.1): with it on, `bash` and `!` commands
// run in bubblewrap (Linux) or sandbox-exec (macOS), and pi's file tools are
// held to the same rule (packages/sandbox). pi itself stays outside: its
// credentials and its connection to the model are not the commands' to reach.
// The choice is a custom entry in the session (setting.ts), read at every
// start, with the folders granted for this session only (T8.1/9); the folders
// Settings › Sandbox grants come from the server at every setup. If
// the sandbox cannot start, nothing runs unsandboxed: bash, `!` and the file
// tools are refused until it is turned off.
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import {
  fileToolBlock,
  findLauncher,
  latestSandboxSetting,
  parseSessionFolders,
  probe,
  SANDBOX_OFF,
  SANDBOX_TYPE,
  sandboxArgv,
  sandboxEntryData,
  sandboxPolicy,
  SandboxRefusal,
  shellLine,
  type Launcher,
  type SandboxFolder,
  type SandboxPolicy,
  type SandboxSetting,
} from "@pi2web/sandbox";
import { BridgeError } from "./channel.ts";
import type { ExtensionApi, ToolCallEvent } from "./pi-api.ts";
import { MAX_SANDBOX_FOLDERS, type SandboxGrants } from "./protocol.ts";

export interface SandboxStatus {
  enabled: boolean;
  network: boolean;
  /** `on`: commands run sandboxed; `unavailable`: on, but the sandbox cannot start, so tools are refused. */
  state: "off" | "on" | "unavailable";
  reason?: string;
  /** Folders granted for this session only. */
  folders?: SandboxFolder[];
}

/** The part of pi's module the bridge needs to replace `bash` (pi maps the import to its own copy). */
interface PiTools {
  createBashToolDefinition(cwd: string, options: { spawnHook: SpawnHook; shellPath?: string; commandPrefix?: string }): Record<string, unknown> & { name: string };
  createLocalBashOperations(options?: { shellPath?: string }): BashOperations;
}
type SpawnHook = (context: { command: string; cwd: string; env: NodeJS.ProcessEnv }) => { command: string; cwd: string; env: NodeJS.ProcessEnv };
interface BashOperations {
  exec(command: string, cwd: string, options: { env?: NodeJS.ProcessEnv } & Record<string, unknown>): Promise<unknown>;
}

const SANDBOXED_TOOLS = new Set(["bash", "read", "write", "edit", "ls", "grep", "find"]);
const UNAVAILABLE = "This session should run in a sandbox, but the sandbox cannot start, so tools are blocked. Turn the sandbox off or fix it.";

const loadPiTools = (): Promise<PiTools> => import("@earendil-works/pi-coding-agent" as string) as Promise<PiTools>;

export interface SandboxOptions {
  /** The server's grants for this process's project folder; rejects when the server cannot be asked. */
  grants: () => Promise<unknown>;
  /** The bridge socket's file: its folder is hidden even inside a granted one. */
  socket?: string;
  /** The host requires the sandbox (ENV_SANDBOX): on whatever the session says, and never turned off. */
  required?: boolean;
  loadPi?: () => Promise<PiTools>;
}

export class SessionSandbox {
  private readonly pi: ExtensionApi;
  private readonly loadPi: () => Promise<PiTools>;
  private readonly grants: SandboxOptions["grants"];
  private readonly socketDir: string | undefined;
  private readonly required: boolean;
  private loading: Promise<void> = Promise.resolve();
  private setting: SandboxSetting = SANDBOX_OFF;
  private ready: { policy: SandboxPolicy; launcher: Launcher; tmpDir: string } | undefined;
  private failure: string | undefined;
  private bashReplaced = false;
  private piTools: PiTools | undefined;
  private cwd = "";
  private sessionDir: string | undefined;
  /** Settings › Sandbox's choice for tools outside the sandbox, from the last grants; asked until known. */
  private outsideTools: "ask" | "allow" = "ask";

  constructor(pi: ExtensionApi, options: SandboxOptions) {
    this.pi = pi;
    this.loadPi = options.loadPi ?? loadPiTools;
    this.grants = options.grants;
    this.socketDir = options.socket ? dirname(options.socket) : undefined;
    this.required = options.required ?? false;
  }

  /** At every session start: the session's choice, and the sandbox made ready for it. */
  load(entries: readonly unknown[], cwd: string, sessionDir: string | undefined): Promise<void> {
    this.cwd = cwd;
    this.sessionDir = sessionDir;
    const chosen = latestSandboxSetting(entries);
    // Required: on, with the network as the session chose it while it was on (an entry cannot turn it off).
    this.setting = this.required ? { enabled: true, network: chosen.enabled ? chosen.network : true, ...(chosen.folders ? { folders: chosen.folders } : {}) } : chosen;
    this.loading = this.setUp();
    return this.loading;
  }

  /** The granted folders changed: a sandbox that is on is set up again (or becomes unavailable). */
  async refresh(): Promise<SandboxStatus> {
    await this.loading;
    this.loading = this.setUp();
    await this.loading;
    return this.status();
  }

  /** The status once the session's start has set the sandbox up. */
  async current(): Promise<SandboxStatus> {
    await this.loading;
    return this.status();
  }

  private async setUp(): Promise<void> {
    this.ready = undefined;
    this.failure = undefined;
    if (!this.setting.enabled) return;
    try {
      this.ready = await this.prepare(this.setting);
    } catch (error) {
      this.failure = error instanceof BridgeError ? error.message : UNAVAILABLE;
    }
  }

  status(): SandboxStatus {
    const { enabled, network, folders } = this.setting;
    const own = folders?.length ? { folders } : {};
    if (!enabled) return { enabled, network, state: "off", ...own };
    return this.ready ? { enabled, network, state: "on", ...own } : { enabled, network, state: "unavailable", reason: this.failure ?? UNAVAILABLE, ...own };
  }

  /**
   * `{ enabled, network, folders? }`: turned on only once the sandbox has started here; recorded in the
   * session, applied now. Without `folders` the session's own folders stay as they are.
   */
  async set(params: unknown): Promise<SandboxStatus> {
    const p = params as { enabled?: unknown; network?: unknown; folders?: unknown } | undefined;
    if (typeof p?.enabled !== "boolean" || typeof p.network !== "boolean") throw new BridgeError("bad_request", "enabled and network must be true or false.");
    const folders = p.folders === undefined ? (this.setting.folders ?? []) : parseSessionFolders(p.folders);
    if (!folders) throw new BridgeError("bad_request", "A session folder must be an absolute path with read or write access (at most 20).");
    const next: SandboxSetting = { enabled: p.enabled, network: p.network, ...(folders.length ? { folders } : {}) };
    if (this.required && !next.enabled) throw new BridgeError("refused", "This device requires the sandbox; it can only be turned off on the remote PC.");
    await this.loading;
    // Prepared first: a sandbox that cannot start is refused, never recorded as on.
    const ready = next.enabled ? await this.prepare(next) : undefined;
    this.pi.appendEntry(SANDBOX_TYPE, sandboxEntryData(next));
    this.setting = next;
    this.ready = ready;
    this.failure = undefined;
    return this.status();
  }

  /** Why a tool call may not run under the sandbox; undefined when it may (or the sandbox is off). */
  toolCallBlock(event: ToolCallEvent, cwd: string): string | undefined {
    if (!this.setting.enabled || !SANDBOXED_TOOLS.has(event.toolName)) return undefined;
    if (!this.ready) return this.failure ?? UNAVAILABLE;
    if (event.toolName === "bash") return this.bashReplaced ? undefined : UNAVAILABLE;
    const path = (event.input as { path?: unknown } | undefined)?.path;
    return fileToolBlock(this.ready.policy, event.toolName, typeof path === "string" ? path : undefined, cwd);
  }

  /** Whether a tool that runs outside the sandbox is asked about first (T8.1/1): with the sandbox on, unless Settings say otherwise. */
  asksBeforeOutside(): boolean {
    return this.setting.enabled && this.outsideTools !== "allow";
  }

  /** pi's `user_bash` (`!` commands): run through the sandbox, or refused when it cannot start. */
  userBash(): { operations: BashOperations } | { result: { output: string; exitCode: number; cancelled: false; truncated: false } } | undefined {
    if (!this.setting.enabled) return undefined;
    const local = this.piTools?.createLocalBashOperations(this.shellOptions());
    if (!this.ready || !local) return { result: { output: `${this.failure ?? UNAVAILABLE}\n`, exitCode: 1, cancelled: false, truncated: false } };
    return { operations: { exec: (command, cwd, options) => local.exec(this.wrap(command, options.env ?? process.env), cwd, options) } };
  }

  private async prepare(setting: SandboxSetting): Promise<NonNullable<SessionSandbox["ready"]>> {
    const launcher = findLauncher(process.platform, process.env.PATH);
    if (!launcher) throw new BridgeError("unavailable", process.platform === "darwin" ? "sandbox-exec was not found." : "bubblewrap (bwrap) is not installed.");
    const grants = await this.fetchGrants();
    const session = this.sessionDir ? [this.sessionDir] : [];
    let policy: SandboxPolicy;
    try {
      policy = sandboxPolicy({
        cwd: this.cwd,
        home: homedir(),
        agentDir: agentDir(),
        extraHidden: [tmpdir(), ...(process.env.TMPDIR ? [process.env.TMPDIR] : []), ...session, ...grants.hidden],
        extraProtected: [...session, ...(this.socketDir ? [this.socketDir] : []), ...grants.hidden],
        // The session's own after Settings › Sandbox's: for a folder in both, the session's access counts.
        folders: [...grants.folders, ...(setting.folders ?? [])],
        writableSensitive: grants.writableSensitive ?? [],
        network: setting.network,
        platform: launcher.platform,
      });
    } catch (error) {
      throw new BridgeError("refused", error instanceof SandboxRefusal ? error.message : "The sandbox cannot be set up for this folder.");
    }
    // Commands on macOS get a temp folder of their own; on Linux /tmp is a fresh one.
    const tmpDir = launcher.platform === "darwin" ? mkdtempSync(join(tmpdir(), "p2w-sandbox-")) : "/tmp";
    const started = await probe(launcher, policy, tmpDir);
    if (!started.ok) throw new BridgeError("unavailable", started.reason);
    await this.replaceBash();
    return { policy, launcher, tmpDir };
  }

  /** The server's answer, checked: without it the sandbox does not start (it would not know Pi2Web's folders). */
  private async fetchGrants(): Promise<SandboxGrants> {
    let answer: unknown;
    try {
      answer = await this.grants();
    } catch {
      throw new BridgeError("unavailable", "The sandbox could not get its folder settings from Pi2Web.");
    }
    const grants = parseGrants(answer);
    if (!grants) throw new BridgeError("unavailable", "Pi2Web sent folder settings the sandbox cannot use.");
    this.outsideTools = grants.outsideTools ?? "ask";
    return grants;
  }

  /**
   * pi's own `bash`, with a spawn hook that turns each command into the
   * sandbox's line; output, timeout and kill stay pi's. Registering it must not
   * change which tools are active (a Read-only pin has no bash).
   */
  private async replaceBash(): Promise<void> {
    if (this.bashReplaced) return;
    try {
      this.piTools ??= await this.loadPi();
    } catch {
      throw new BridgeError("unavailable", "pi's bash tool could not be loaded.");
    }
    const active = this.pi.getActiveTools();
    const definition = this.piTools.createBashToolDefinition(this.cwd, { ...this.shellOptions(), spawnHook: (context) => this.spawn(context) });
    this.pi.registerTool(definition as unknown as Parameters<ExtensionApi["registerTool"]>[0]);
    this.pi.setActiveTools(active);
    this.bashReplaced = true;
  }

  private spawn(context: { command: string; cwd: string; env: NodeJS.ProcessEnv }): { command: string; cwd: string; env: NodeJS.ProcessEnv } {
    if (!this.setting.enabled) return context;
    // The gate refused the call already; this is the second lock.
    if (!this.ready) throw new Error(UNAVAILABLE);
    return { ...context, command: this.wrap(context.command, context.env) };
  }

  private wrap(command: string, env: NodeJS.ProcessEnv): string {
    if (!this.ready) throw new Error(UNAVAILABLE);
    const { launcher, policy, tmpDir } = this.ready;
    return shellLine(sandboxArgv(launcher, policy, env, command, tmpDir));
  }

  private shellOptions(): { shellPath?: string; commandPrefix?: string } {
    const settings = this.pi.getSettings() as { shellPath?: unknown; shellCommandPrefix?: unknown };
    return {
      ...(typeof settings.shellPath === "string" ? { shellPath: settings.shellPath } : {}),
      ...(typeof settings.shellCommandPrefix === "string" ? { commandPrefix: settings.shellCommandPrefix } : {}),
    };
  }
}

/** pi's agent folder, as pi finds it. */
function agentDir(): string {
  const configured = process.env.PI_CODING_AGENT_DIR;
  if (!configured) return join(homedir(), ".pi", "agent");
  return configured === "~" ? homedir() : configured.startsWith("~/") ? join(homedir(), configured.slice(2)) : configured;
}

// eslint-disable-next-line no-control-regex -- a path with one is not a folder setting
const CONTROL = /[\u0000-\u001f\u007f]/;
const plainPath = (path: unknown): path is string => typeof path === "string" && path.length <= 4096 && isAbsolute(path) && !CONTROL.test(path);

function parseGrants(answer: unknown): SandboxGrants | undefined {
  const a = answer as { folders?: unknown; hidden?: unknown; outsideTools?: unknown; writableSensitive?: unknown } | undefined;
  // The settings' folders, and a linked worktree's git dir (modules/sandbox).
  if (!Array.isArray(a?.folders) || !Array.isArray(a.hidden) || a.folders.length > MAX_SANDBOX_FOLDERS + 1 || a.hidden.length > 10) return undefined;
  const folders: SandboxGrants["folders"] = [];
  for (const folder of a.folders as unknown[]) {
    const f = folder as { path?: unknown; access?: unknown } | undefined;
    if (!plainPath(f?.path) || (f.access !== "read" && f.access !== "write")) return undefined;
    folders.push({ path: f.path, access: f.access });
  }
  if (!a.hidden.every(plainPath)) return undefined;
  if (a.outsideTools !== undefined && a.outsideTools !== "ask" && a.outsideTools !== "allow") return undefined;
  const freed = a.writableSensitive;
  if (freed !== undefined && (!Array.isArray(freed) || freed.length > MAX_SANDBOX_FOLDERS || !freed.every(plainPath))) return undefined;
  return {
    folders,
    hidden: a.hidden as string[],
    ...(a.outsideTools ? { outsideTools: a.outsideTools } : {}),
    ...(freed ? { writableSensitive: freed as string[] } : {}),
  };
}
