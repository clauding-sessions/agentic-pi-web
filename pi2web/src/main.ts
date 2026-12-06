#!/usr/bin/env node
// `pi2web` — start the server, or `pi2web rotate-secrets` to log everyone out.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import {
  AuthThrottle,
  Authenticator,
  BridgeHost,
  ConfigError,
  DebugRegistry,
  InsecureStateError,
  ProcessManager,
  checkPi,
  childEnv,
  createApp,
  createPublicApp,
  hasPublicRoutes,
  publicListenerUrl,
  isLoopbackHost,
  piResources,
  loadConfig,
  loadSecrets,
  rotateSecrets,
  type Config,
  type Logger,
  type ServerContext,
} from "@pi2web/server";
import { builtinSwitches, globalSettingsPath, parseHttpProxy, proxyLaunchEnv, readSettingsFile, TrustStore, type Settings } from "@pi2web/pi-config";
import { MODULES } from "./modules.ts";
import { runWithProxy } from "./proxy-launch.ts";
import { runWorkflowsCommand } from "./workflow-cli.ts";

const log: Logger = {
  info: (message) => console.warn(`[pi2web] ${message}`),
  warn: (message) => console.warn(`[pi2web] warning: ${message}`),
  error: (message, error) => console.error(`[pi2web] ${message}`, error ?? ""),
};

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  return pkg.version;
}

/** The web app built next to this file (`npm run build`), when P2W_WEB_DIR does not name one. */
function builtWebDir(): string | undefined {
  const dir = fileURLToPath(new URL("../packages/web/dist/", import.meta.url));
  return existsSync(join(dir, "index.html")) ? dir : undefined;
}

function browserUrl(config: Config, port: number, token: string | undefined): string {
  const host = isLoopbackHost(config.host) || config.host === "0.0.0.0" || config.host === "::" ? "127.0.0.1" : config.host;
  const bracketed = host.includes(":") ? `[${host}]` : host;
  return `http://${bracketed}:${port}/${token ? `?token=${token}` : ""}`;
}

type Fetch = (request: Request) => Response | Promise<Response>;

async function listen(fetch: Fetch, hostname: string, port: number): Promise<ServerType> {
  const server = serve({ fetch, hostname, port });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  return server;
}

/** Stops accepting, then cuts what is still open after a moment (a chat stream, a slow caller). */
async function closeServer(server: ServerType): Promise<void> {
  const timer = setTimeout(() => (server as { closeAllConnections?: () => void }).closeAllConnections?.(), 5_000);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  clearTimeout(timer);
}

export async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  let config: Config;
  try {
    config = loadConfig(env);
    config = { ...config, webDir: config.webDir ?? builtWebDir() };
    if (argv[0] === "rotate-secrets") {
      rotateSecrets(config.stateDir);
      log.info("New server key and access token created. Restart Pi2Web to use them.");
      return 0;
    }
    if (argv[0] === "workflows") {
      return runWorkflowsCommand(argv.slice(1), config.stateDir, { out: (text) => process.stdout.write(`${text}\n`), err: (text) => log.error(text) }, env);
    }
    if (argv.length > 0) {
      log.error(`Unknown command: ${argv[0]}. Usage: pi2web [rotate-secrets | workflows …]`);
      return 2;
    }
    // pi's httpProxy for Pi2Web itself: Node applies a proxy only from the start of a process.
    const settingsProxy = parseHttpProxy((await readSettingsFile(globalSettingsPath(config.piAgentDir)).catch((): Settings => ({}))).httpProxy);
    const proxied = proxyLaunchEnv(env, settingsProxy);
    if (proxied) return runWithProxy(proxied);
    const secrets = loadSecrets(config.stateDir);
    const pi = await checkPi(env);
    if (!pi.ok) log.warn(pi.message);

    const credential = config.auth === "password" ? config.password : config.auth === "token" ? secrets.accessToken : undefined;
    if (config.auth === "none") log.warn("Authentication is off. Any local user or process can control pi.");
    if (!isLoopbackHost(config.host)) {
      log.warn(`Listening on ${config.host}. Put a TLS reverse proxy in front; plain HTTP exposes the login on the network.`);
    }

    // Every pi gets the bridge extension and its own key (PLAN §8 E29).
    const bridge = new BridgeHost({ log });
    const processes: ProcessManager = new ProcessManager({
      piPath: pi.ok ? pi.path : undefined,
      bridge,
      // A subagent without extensions loads built-in MCP only where the settings leave it on (a trusted project's included).
      // pi's resolver answers in the control process; without it neither loads (fail closed).
      builtins: async (cwd): Promise<{ mcp: boolean; toolSearch: boolean }> => {
        const home = env.HOME ?? "/";
        const trusted = await new TrustStore(config.piAgentDir).status(cwd, home).then((s) => s.trusted, () => false);
        const resolve = async (dir: string, trust: boolean) => (await piResources(processes, { cwd: dir, trusted: trust })).resources;
        const switches = await builtinSwitches(config.piAgentDir, cwd, trusted, resolve).catch((error: unknown) => {
          log.warn(`pi's resolver did not answer; the subagent starts without built-in MCP and tool search: ${error instanceof Error ? error.message : String(error)}`);
          return undefined;
        });
        return { mcp: switches?.mcp.enabled ?? false, toolSearch: switches?.["tool-search"].enabled ?? false };
      },
      env: childEnv(env),
      idleTimeoutMs: config.idleTimeoutMs,
      maxProcesses: config.maxProcesses,
      log,
    });
    const ctx: ServerContext = {
      config,
      auth: new Authenticator(credential, secrets.serverKey),
      throttle: new AuthThrottle(),
      log,
      pi,
      processes,
      debug: new DebugRegistry(),
      version: version(),
    };
    const app = createApp(ctx, MODULES);
    const server = await listen(app.fetch, config.host, config.port);
    // The public listener (W1): only the routes modules mark public, on their own port.
    let publicServer: ServerType | undefined;
    if (config.publicListener && hasPublicRoutes(MODULES)) {
      try {
        publicServer = await listen(createPublicApp(ctx, MODULES).fetch, config.publicListener.host, config.publicListener.port);
      } catch (error) {
        // No silent half start: webhooks would look active and answer nobody.
        log.error(`The public listener cannot use ${config.publicListener.host}:${config.publicListener.port}. Choose another P2W_PUBLIC_PORT, or P2W_PUBLIC_PORT=off.`, (error as NodeJS.ErrnoException).code);
        await closeServer(server);
        await processes.closeAll();
        await bridge.close();
        return 1;
      }
    }
    if (publicServer && config.publicListener) {
      ctx.publicAddress = { host: config.publicListener.host, port: (publicServer.address() as AddressInfo).port };
    }
    for (const module of MODULES) {
      await module.start?.().catch((error: unknown) => log.error(`${module.name} did not start`, error));
    }
    const { port } = server.address() as AddressInfo;
    process.stdout.write(`Pi2Web ${ctx.version} is running.\nOpen: ${browserUrl(config, port, config.auth === "token" ? secrets.accessToken : undefined)}\n`);
    if (ctx.publicAddress) process.stdout.write(`Public routes (webhooks, forms, chats): ${publicListenerUrl(ctx.publicAddress)}\n`);
    else if (!config.publicListener) log.warn("The public listener is off (P2W_PUBLIC_PORT=off): webhooks, forms and chats are unreachable.");

    await new Promise<void>((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
    // Modules first (workflow runs finish or stop), then pi sessions: their runs end in order and write their session files.
    for (const module of MODULES) {
      await module.close?.().catch((error: unknown) => log.error(`${module.name} did not stop cleanly`, error));
    }
    if (publicServer) await closeServer(publicServer);
    await processes.closeAll();
    await bridge.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return 0;
  } catch (error) {
    if (error instanceof ConfigError || error instanceof InsecureStateError) {
      log.error(error.message);
      return 1;
    }
    throw error;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
