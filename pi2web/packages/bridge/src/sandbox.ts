// The session sandbox inside pi (T8.1): with it on, `bash` and `!` commands
// run in bubblewrap (Linux) or sandbox-exec (macOS), and pi's file tools are
// held to the same rule (packages/sandbox). pi itself stays outside: its
// credentials and its connection to the model are not the commands' to reach.
// The choice is a custom entry in the session (setting.ts), read at every
// start. If the sandbox cannot start, nothing runs unsandboxed: bash, `!` and
// the file tools are refused until it is turned off.
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  fileToolBlock,
  findLauncher,
  latestSandboxSetting,
  probe,
  SANDBOX_OFF,
  SANDBOX_TYPE,
  sandboxArgv,
  sandboxEntryData,
  sandboxPolicy,
  SandboxRefusal,
  shellLine,
  type Launcher,
  type SandboxPolicy,
  type SandboxSetting,
} from "@pi2web/sandbox";
import { BridgeError } from "./channel.ts";
import type { ExtensionApi, ToolCallEvent } from "./pi-api.ts";

export interface SandboxStatus {
  enabled: boolean;
  network: boolean;
  /** `on`: commands run sandboxed; `unavailable`: on, but the sandbox cannot start, so tools are refused. */
  state: "off" | "on" | "unavailable";
  reason?: string;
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

export class SessionSandbox {
  private readonly pi: ExtensionApi;
  private readonly loadPi: () => Promise<PiTools>;
  private setting: SandboxSetting = SANDBOX_OFF;
  private ready: { policy: SandboxPolicy; launcher: Launcher; tmpDir: string } | undefined;
  private failure: string | undefined;
  private bashReplaced = false;
  private piTools: PiTools | undefined;
  private cwd = "";
  private sessionDir: string | undefined;

  constructor(pi: ExtensionApi, loadPi: () => Promise<PiTools> = loadPiTools) {
    this.pi = pi;
    this.loadPi = loadPi;
  }

  /** At every session start: the session's choice, and the sandbox made ready for it. */
  async load(entries: readonly unknown[], cwd: string, sessionDir: string | undefined): Promise<void> {
    this.cwd = cwd;
    this.sessionDir = sessionDir;
    this.setting = latestSandboxSetting(entries);
    this.ready = undefined;
    this.failure = undefined;
    if (!this.setting.enabled) return;
    try {
      await this.prepare(this.setting);
    } catch (error) {
      this.failure = error instanceof BridgeError ? error.message : UNAVAILABLE;
    }
  }

  status(): SandboxStatus {
    const { enabled, network } = this.setting;
    if (!enabled) return { enabled, network, state: "off" };
    return this.ready ? { enabled, network, state: "on" } : { enabled, network, state: "unavailable", reason: this.failure ?? UNAVAILABLE };
  }

  /** `{ enabled, network }`: turned on only once the sandbox has started here; recorded in the session, applied now. */
  async set(params: unknown): Promise<SandboxStatus> {
    const p = params as { enabled?: unknown; network?: unknown } | undefined;
    if (typeof p?.enabled !== "boolean" || typeof p.network !== "boolean") throw new BridgeError("bad_request", "enabled and network must be true or false.");
    const next: SandboxSetting = { enabled: p.enabled, network: p.network };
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
    let policy: SandboxPolicy;
    try {
      policy = sandboxPolicy({
        cwd: this.cwd,
        home: homedir(),
        agentDir: agentDir(),
        extraHidden: [tmpdir(), ...(process.env.TMPDIR ? [process.env.TMPDIR] : []), ...(this.sessionDir ? [this.sessionDir] : [])],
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
