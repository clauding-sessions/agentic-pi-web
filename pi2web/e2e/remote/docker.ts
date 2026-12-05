// Docker for the remote E2E test (e2e/remote.test.ts): the image, networks
// and the two machines. Every container is privileged: wireguard-go needs
// /dev/net/tun and NET_ADMIN, bwrap needs to mount /proc in its namespace.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** pi2web/: mounted read-only at /p2w on both machines. */
export const REPO = join(HERE, "..", "..");

export interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

export function docker(args: string[], options: { input?: string | Buffer; timeoutMs?: number } = {}): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 120_000);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(options.input ?? "");
  });
}

/** Like docker(), but a failure throws with what docker said. */
export async function must(args: string[], options: { input?: string | Buffer; timeoutMs?: number } = {}): Promise<string> {
  const result = await docker(args, options);
  if (result.code !== 0) throw new Error(`docker ${args.slice(0, 3).join(" ")} … failed (${result.code}): ${result.stderr || result.stdout}`);
  return result.stdout;
}

/** Why the test cannot run here, or false. */
export function dockerMissing(): string | false {
  const info = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { encoding: "utf8" });
  return info.status === 0 ? false : "docker is not available";
}

/** The image, built once per Dockerfile content (apt needs the network: the build uses the host's). */
export async function image(): Promise<string> {
  const hash = createHash("sha256").update(readFileSync(join(HERE, "Dockerfile"))).digest("hex").slice(0, 12);
  const tag = `p2w-e2e-remote:${hash}`;
  if ((await docker(["image", "inspect", tag])).code === 0) return tag;
  await must(["build", "--network", "host", "-t", tag, HERE], { timeoutMs: 900_000 });
  return tag;
}

/** Node.js and pi of this machine, for the containers (the image is Ubuntu 24.04 with glibc, like the usual hosts). */
export function hostTools(piPath: string): { node: string; piPackage: string; piBin: string } {
  let dir = dirname(realpathSync(piPath));
  while (!existsSync(join(dir, "package.json")) || JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name !== "@earendil-works/pi-coding-agent") {
    if (dirname(dir) === dir) throw new Error(`No pi package above ${piPath}.`);
    dir = dirname(dir);
  }
  const bin = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).bin as Record<string, string> | string;
  const piBin = typeof bin === "string" ? bin : bin.pi;
  if (!piBin) throw new Error(`The pi package at ${dir} names no pi command.`);
  return { node: realpathSync(process.execPath), piPackage: dir, piBin };
}

export interface ExecOptions {
  user?: string;
  env?: Record<string, string>;
  input?: string | Buffer;
  timeoutMs?: number;
}

export class Machine {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }

  static async start(options: { name: string; image: string; network: string; ip?: string; tools: ReturnType<typeof hostTools>; publish?: string[] }): Promise<Machine> {
    const { tools } = options;
    await docker(["rm", "-f", options.name]);
    await must([
      "run", "-d", "--init", "--privileged", "--name", options.name, "--hostname", options.name,
      "--network", options.network, ...(options.ip ? ["--ip", options.ip] : []),
      ...(options.publish ?? []).flatMap((p) => ["-p", p]),
      "-v", `${tools.node}:/usr/local/bin/node:ro`,
      "-v", `${tools.piPackage}:/opt/pi:ro`,
      "-v", `${REPO}:/p2w:ro`,
      options.image,
      "sh", "-c", `ln -sf /opt/pi/${tools.piBin} /usr/local/bin/pi && exec sleep infinity`,
    ]);
    return new Machine(options.name);
  }

  private args(command: string[], options: ExecOptions, detach = false): string[] {
    const env = Object.entries(options.env ?? {}).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
    const user = options.user ? ["-u", options.user, "-e", `HOME=${options.user === "root" ? "/root" : `/home/${options.user}`}`] : [];
    return ["exec", ...(detach ? ["-d"] : ["-i"]), ...user, ...env, this.name, ...command];
  }

  exec(command: string[], options: ExecOptions = {}): Promise<Result> {
    return docker(this.args(command, options), { input: options.input, timeoutMs: options.timeoutMs });
  }

  async sh(script: string, options: ExecOptions = {}): Promise<string> {
    const result = await this.exec(["sh", "-c", `umask 022; ${script}`], options);
    if (result.code !== 0) throw new Error(`${this.name}: ${script.slice(0, 80)} failed (${result.code}): ${result.stderr || result.stdout}`);
    return result.stdout;
  }

  /** Runs in the background; output goes to the given file in the container. */
  async background(script: string, log: string, options: ExecOptions = {}): Promise<void> {
    await must(this.args(["sh", "-c", `umask 022; exec >>${log} 2>&1; ${script}`], options, true));
  }

  async ip(network: string): Promise<string> {
    return (await must(["inspect", "-f", `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, this.name])).trim();
  }

  async remove(): Promise<void> {
    await docker(["rm", "-f", this.name]);
  }
}

export async function network(name: string): Promise<{ name: string; subnet: string; gateway: string; remove(): Promise<void> }> {
  await docker(["network", "rm", name]);
  await must(["network", "create", name]);
  const [subnet = "", gateway = ""] = (await must(["network", "inspect", "-f", "{{(index .IPAM.Config 0).Subnet}} {{(index .IPAM.Config 0).Gateway}}", name])).trim().split(" ");
  return { name, subnet, gateway, remove: async () => void (await docker(["network", "rm", name])) };
}
