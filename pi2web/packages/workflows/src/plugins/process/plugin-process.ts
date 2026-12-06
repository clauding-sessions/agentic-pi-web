// The workflow plugins' own process (T9.5/3, W4), seen from the server: it
// starts with the first plugin to load, loads each set of plugins as a new
// generation and registers their types as proxies (plugin-proxies.ts). A
// watchdog pings it; one that crashed or stopped answering is ended and
// started again, and `onRestart` loads the plugins anew, which activates the
// workflows that use them again. Running calls into it fail with a node error.
import { fileURLToPath } from "node:url";
import { WorkflowError } from "../../errors.ts";
import type { NodeTypeRegistry } from "../../registry.ts";
import type { LoadedPlugin } from "../loader.ts";
import { LoadAnswer } from "./plugin-wire.ts";
import { notRunning, proxyCredentialType, proxyNodeType, type PluginLink } from "./plugin-proxies.ts";
import { RpcEndpoint, RpcTimeoutError } from "./rpc-endpoint.ts";
import { ServerScopes } from "./server-scopes.ts";

const ENTRY = fileURLToPath(new URL("./plugin-child.ts", import.meta.url));

export interface PluginProcessOptions {
  /** After a restart: load the plugins again (the service's last reload). */
  onRestart?: () => void;
  /** Time for a synchronous call (ports, webhook paths); default 2 s. */
  syncTimeoutMs?: number;
  pingIntervalMs?: number;
  /** A ping not answered in this time ends the process; default 10 s. */
  pingTimeoutMs?: number;
  log?: (message: string) => void;
}

const LOAD_TIMEOUT_MS = 120_000;
const MAX_RESTART_DELAY_MS = 30_000;

export class PluginProcess {
  readonly #options: Required<Omit<PluginProcessOptions, "onRestart">> & Pick<PluginProcessOptions, "onRestart">;
  readonly #scopes = new ServerScopes();
  #rpc: RpcEndpoint | undefined;
  #generation = 0;
  #watchdog: NodeJS.Timeout | undefined;
  #restartTimer: NodeJS.Timeout | undefined;
  #restartDelay = 1_000;
  #startedAt = 0;
  #closed = false;
  /** How often the process stopped and was started again (Debug, tests). */
  restarts = 0;

  constructor(options: PluginProcessOptions = {}) {
    this.#options = {
      syncTimeoutMs: options.syncTimeoutMs ?? 2_000,
      pingIntervalMs: options.pingIntervalMs ?? 5_000,
      pingTimeoutMs: options.pingTimeoutMs ?? 10_000,
      log: options.log ?? ((message) => console.error(`[pi2web:workflow] ${message}`)),
      ...(options.onRestart ? { onRestart: options.onRestart } : {}),
    };
  }

  /** The process's pid while it runs. */
  get pid(): number | undefined {
    return this.#rpc && !this.#rpc.closed ? this.#rpc.pid : undefined;
  }

  /**
   * Loads the plugin packages in `dirs` as a new generation and registers their types in
   * `registry` as proxies. Without packages the process does not start.
   */
  async load(dirs: readonly string[], registry: NodeTypeRegistry): Promise<LoadedPlugin[]> {
    if (dirs.length === 0) return [];
    if (this.#closed) throw new WorkflowError("plugin_unavailable", "The workflow plugin process was closed");
    const rpc = this.#ensure();
    const generation = ++this.#generation;
    const answer = LoadAnswer.parse(await rpc.request("load", { generation, dirs: [...dirs] }, { timeoutMs: LOAD_TIMEOUT_MS }));
    const link: PluginLink = {
      generation,
      scopes: this.#scopes,
      rpc: () => {
        if (rpc.closed) throw notRunning();
        return rpc;
      },
      stuck: () => this.#stuck(rpc, "did not answer in time"),
      syncTimeoutMs: this.#options.syncTimeoutMs,
    };
    registry.errors.push(...answer.registryErrors);
    return answer.plugins.map((plugin) => {
      const loaded: LoadedPlugin = { name: plugin.name, version: plugin.version, dir: plugin.dir, nodeTypes: [], credentialTypes: [], errors: [...plugin.errors] };
      if (plugin.namespace) loaded.namespace = plugin.namespace;
      const namespace = plugin.namespace;
      if (!namespace) return loaded;
      for (const wire of plugin.credentialTypes) {
        try {
          loaded.credentialTypes.push(registry.registerCredentialType(proxyCredentialType(wire, `${namespace}.${wire.name}`, link), { namespace, owner: plugin.name }).name);
        } catch (error) {
          loaded.errors.push(error instanceof Error ? error.message : String(error));
        }
      }
      for (const wire of plugin.nodeTypes) {
        const registered = registry.tryRegister(proxyNodeType(wire, `${namespace}.${wire.name}`, link), { namespace, source: "plugin", owner: plugin.name });
        if (registered) loaded.nodeTypes.push(registered.type);
      }
      return loaded;
    });
  }

  close(): void {
    this.#closed = true;
    if (this.#restartTimer) clearTimeout(this.#restartTimer);
    this.#stopWatchdog();
    this.#rpc?.close();
    this.#rpc = undefined;
  }

  #ensure(): RpcEndpoint {
    if (this.#rpc && !this.#rpc.closed) return this.#rpc;
    if (this.#restartTimer) {
      clearTimeout(this.#restartTimer);
      this.#restartTimer = undefined;
    }
    const rpc = new RpcEndpoint("server", ENTRY);
    this.#scopes.install(rpc);
    rpc.onClose((event) => this.#closedUnexpectedly(rpc, event));
    this.#rpc = rpc;
    this.#startedAt = Date.now();
    this.#startWatchdog(rpc);
    return rpc;
  }

  #startWatchdog(rpc: RpcEndpoint): void {
    this.#stopWatchdog();
    let waiting = false;
    this.#watchdog = setInterval(() => {
      if (waiting || rpc.closed) return;
      waiting = true;
      rpc.request("ping", null, { timeoutMs: this.#options.pingTimeoutMs }).then(
        () => { waiting = false; },
        (error: unknown) => {
          waiting = false;
          if (error instanceof RpcTimeoutError) this.#stuck(rpc, `did not answer for ${Math.round(this.#options.pingTimeoutMs / 1000)} s`);
        },
      );
    }, this.#options.pingIntervalMs);
    this.#watchdog.unref();
  }

  #stopWatchdog(): void {
    if (this.#watchdog) clearInterval(this.#watchdog);
    this.#watchdog = undefined;
  }

  #stuck(rpc: RpcEndpoint, why: string): void {
    if (rpc.closed || this.#rpc !== rpc) return;
    this.#options.log(`the workflow plugin process ${why}; it is ended and started again`);
    rpc.close();
    this.#restartLater(rpc);
  }

  #closedUnexpectedly(rpc: RpcEndpoint, event: { code: number | null; signal: string | null }): void {
    if (this.#closed || this.#rpc !== rpc) return;
    if (event.signal !== "SIGKILL" || event.code !== null) {
      this.#options.log(`the workflow plugin process stopped (${event.signal ?? `exit code ${String(event.code)}`}); it is started again`);
    }
    this.#restartLater(rpc);
  }

  #restartLater(rpc: RpcEndpoint): void {
    if (this.#closed || this.#rpc !== rpc || this.#restartTimer) return;
    this.#stopWatchdog();
    // A process that ran a while starts again at once; one that keeps crashing waits longer each time.
    if (Date.now() - this.#startedAt > 60_000) this.#restartDelay = 1_000;
    const delay = this.#restartDelay;
    this.#restartDelay = Math.min(this.#restartDelay * 2, MAX_RESTART_DELAY_MS);
    this.#restartTimer = setTimeout(() => {
      this.#restartTimer = undefined;
      if (this.#closed) return;
      this.restarts += 1;
      this.#ensure();
      this.#options.onRestart?.();
    }, delay);
    this.#restartTimer.unref();
  }
}
