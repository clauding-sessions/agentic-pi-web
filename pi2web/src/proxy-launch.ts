// Pi2Web with a proxy (T6.6/1): Node reads `NODE_USE_ENV_PROXY` only when a
// process starts, so the server runs once more as a child with the proxy's
// environment (@pi2web/pi-config's proxyLaunchEnv) and this process only
// passes signals on and returns the child's exit code.
import { spawn } from "node:child_process";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export function runWithProxy(env: NodeJS.ProcessEnv): Promise<number> {
  const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { env, stdio: "inherit" });
  const forward = (signal: NodeJS.Signals) => child.kill(signal);
  for (const signal of SIGNALS) process.on(signal, forward);
  return new Promise((resolve) => {
    const done = (code: number) => {
      for (const signal of SIGNALS) process.off(signal, forward);
      resolve(code);
    };
    child.once("error", () => done(1));
    child.once("exit", (code, signal) => done(code ?? (signal ? 128 + 15 : 1)));
  });
}
