// Helpers of the live security probes (e2e/security*.test.ts): the real
// server in its own process, raw HTTP, and a machine with hostile content.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

export const MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
export const PASSWORD = "correct-horse-battery-staple";

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** Raw HTTP, so the test sets any Host, Origin or path it wants. */
export function http(port: number, options: { method?: string; path: string; headers?: Record<string, string>; body?: string }): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path, headers: { host: `127.0.0.1:${port}`, ...options.headers } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

export async function until(check: () => Promise<boolean>, what: string, ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await check()) return;
  throw new Error(`timed out waiting for ${what}`);
}

export const basic = (password: string) => `Basic ${Buffer.from(`pi:${password}`).toString("base64")}`;
export const AUTH = { authorization: basic(PASSWORD) };
export const JSON_AUTH = { ...AUTH, "content-type": "application/json" };

export interface Server {
  port: number;
  publicPort: number;
  child: ChildProcess;
  output(): string;
  stop(): Promise<void>;
}

/** Starts the server; resolves once it listens, or with its exit code if it refuses to start. */
export function start(env: NodeJS.ProcessEnv): Promise<Server | { exitCode: number | null; output: string }> {
  const child = spawn(process.execPath, [MAIN], { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ exitCode: -1, output: `${output}\n(no start within 30 s)` }), 30_000);
    child.once("exit", (exitCode) => {
      clearTimeout(timer);
      resolve({ exitCode, output });
    });
    const check = () => {
      if (!output.includes("is running")) return;
      child.stdout.off("data", check);
      clearTimeout(timer);
      resolve({
        port: Number(env.P2W_PORT),
        publicPort: Number(env.P2W_PUBLIC_PORT),
        child,
        output: () => output,
        stop: async () => {
          if (child.exitCode !== null) return;
          const gone = new Promise((r) => child.once("exit", r));
          child.kill("SIGTERM");
          await gone;
        },
      });
    };
    child.stdout.on("data", check);
  });
}

export async function running(t: TestContext, env: NodeJS.ProcessEnv): Promise<Server> {
  const server = await start(env);
  if (!("port" in server)) throw new Error(`the server did not start (${server.exitCode}): ${server.output}`);
  t.after(() => server.stop());
  return server;
}

/** A home, a state folder, a project with a hostile Git repository, and a folder outside every root. */
export function machine(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "p2w-sec-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const home = join(root, "home");
  const state = join(root, "state");
  const project = join(root, "project");
  const outside = join(root, "outside");
  for (const dir of [home, project, outside]) mkdirSync(dir, { recursive: true });
  mkdirSync(state, { mode: 0o700 });
  writeFileSync(join(outside, "secret.txt"), "outside\n");
  symlinkSync(outside, join(project, "link-out"));
  writeFileSync(join(project, "page.html"), "<script>fetch('/api/sessions')</script>");
  writeFileSync(join(project, "image.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
  // S5: a repository whose own configuration names commands git would run by itself.
  const markers = { fsmonitor: join(root, "fsmonitor-ran"), filter: join(root, "filter-ran"), diff: join(root, "diff-ran") };
  const git = (...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: project, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(join(project, "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "init");
  git("config", "core.fsmonitor", `touch ${markers.fsmonitor}`);
  git("config", "filter.evil.clean", `touch ${markers.filter}; cat`);
  git("config", "diff.external", `touch ${markers.diff}`);
  writeFileSync(join(project, ".gitattributes"), "*.txt filter=evil\n");
  writeFileSync(join(project, "a.txt"), "two\n");
  return { root, home, state, project, outside, markers };
}

export function baseEnv(m: ReturnType<typeof machine>, extra: Record<string, string>): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: m.home, P2W_STATE_DIR: m.state, PI_OFFLINE: "1", ...extra };
}
