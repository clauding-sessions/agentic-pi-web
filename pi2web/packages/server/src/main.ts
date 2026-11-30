#!/usr/bin/env node
// `pi2web` — start the server, or `pi2web rotate-secrets` to log everyone out.
import { readFileSync, realpathSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp, type Logger, type ServerContext } from "./app.ts";
import { AuthThrottle, Authenticator } from "./auth.ts";
import { ConfigError, isLoopbackHost, loadConfig, type Config } from "./config.ts";
import { MODULES } from "./modules.ts";
import { checkPi } from "./pi-binary.ts";
import { ProcessManager, childEnv } from "./processes.ts";
import { InsecureStateError, loadSecrets, rotateSecrets } from "./secrets.ts";

const log: Logger = {
  info: (message) => console.warn(`[pi2web] ${message}`),
  warn: (message) => console.warn(`[pi2web] warning: ${message}`),
  error: (message, error) => console.error(`[pi2web] ${message}`, error ?? ""),
};

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string };
  return pkg.version;
}

function browserUrl(config: Config, port: number, token: string | undefined): string {
  const host = isLoopbackHost(config.host) || config.host === "0.0.0.0" || config.host === "::" ? "127.0.0.1" : config.host;
  const bracketed = host.includes(":") ? `[${host}]` : host;
  return `http://${bracketed}:${port}/${token ? `?token=${token}` : ""}`;
}

export async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  let config: Config;
  try {
    config = loadConfig(env);
    if (argv[0] === "rotate-secrets") {
      rotateSecrets(config.stateDir);
      log.info("New server key and access token created. Restart Pi2Web to use them.");
      return 0;
    }
    if (argv.length > 0) {
      log.error(`Unknown command: ${argv[0]}. Usage: pi2web [rotate-secrets]`);
      return 2;
    }
    const secrets = loadSecrets(config.stateDir);
    const pi = await checkPi(env);
    if (!pi.ok) log.warn(pi.message);

    const credential = config.auth === "password" ? config.password : config.auth === "token" ? secrets.accessToken : undefined;
    if (config.auth === "none") log.warn("Authentication is off. Any local user or process can control pi.");
    if (!isLoopbackHost(config.host)) {
      log.warn(`Listening on ${config.host}. Put a TLS reverse proxy in front; plain HTTP exposes the login on the network.`);
    }

    const processes = new ProcessManager({
      piPath: pi.ok ? pi.path : undefined,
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
      version: version(),
    };
    const app = createApp(ctx, MODULES);
    const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port });
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const { port } = server.address() as AddressInfo;
    process.stdout.write(`Pi2Web ${ctx.version} is running.\nOpen: ${browserUrl(config, port, config.auth === "token" ? secrets.accessToken : undefined)}\n`);

    await new Promise<void>((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
    // pi sessions first: their runs end in order and write their session files.
    await processes.closeAll();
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
