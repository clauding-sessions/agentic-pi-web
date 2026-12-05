// Server names: what pi accepts, a free one beside the taken ones, and a
// name guessed from a package, a URL or a command line.

export const SERVER_NAME = /^[A-Za-z0-9_-]+$/;

const MAX_NAME_LENGTH = 48;

/** A name pi accepts (`[A-Za-z0-9_-]`), or `""` when nothing usable is left. */
export function sanitizeServerName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, MAX_NAME_LENGTH)
    .replace(/[-_]+$/g, "");
}

/** Whether pi accepts `name` as a server name (SDK `validateMcpServerConfig`). */
export function isValidServerName(name: string): boolean {
  return SERVER_NAME.test(name);
}

/** `name`, or `name-2`, `name-3`… whichever is not taken. */
export function suggestFreeName(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(name)) return name;
  for (let count = 2; ; count++) {
    const candidate = `${name}-${count}`;
    if (!used.has(candidate)) return candidate;
  }
}

const GENERIC_NAMES = new Set(["mcp", "server", "mcp-server", "mcpserver", "cli", "index", "main", "app", "src", "dist", "build", "bin", "lib"]);

/** `@modelcontextprotocol/server-filesystem` → `filesystem`, `@playwright/mcp@latest` → `playwright`. */
export function nameFromPackage(spec: string): string {
  let rest = spec.trim();
  const versionAt = rest.lastIndexOf("@");
  if (versionAt > 0) rest = rest.slice(0, versionAt);
  rest = rest.replace(/==.*$|\[.*\]$/, "");
  let scope = "";
  const scoped = /^@([^/]+)\/(.+)$/.exec(rest);
  if (scoped?.[1] && scoped[2]) {
    scope = scoped[1];
    rest = scoped[2];
  } else if (rest.includes("/")) {
    const segments = rest.split("/").filter(Boolean);
    rest = segments[segments.length - 1] ?? rest;
  }
  const stripped = stripMcpAffixes(rest);
  if (stripped && !GENERIC_NAMES.has(stripped.toLowerCase())) return stripped;
  return stripMcpAffixes(scope) || scope || stripped || rest;
}

const MCP_AFFIXES = [/^mcp[-_]server[-_]/i, /^server[-_]/i, /^mcp[-_]/i, /[-_]mcp[-_]server$/i, /[-_]mcp$/i, /[-_]server$/i];

/** `mcp-server-git` → `git`, `context7-mcp` → `context7`; never strips a name down to nothing. */
function stripMcpAffixes(name: string): string {
  let result = name;
  for (let changed = true; changed;) {
    changed = false;
    for (const affix of MCP_AFFIXES) {
      const next = result.replace(affix, "");
      if (next !== result && next) {
        result = next;
        changed = true;
      }
    }
  }
  return result;
}

const URL_NOISE_LABELS = new Set(["mcp", "www", "api", "app", "server", "servers", "remote", "gateway"]);

/** `https://mcp.notion.com/mcp` → `notion`; loopback hosts → `local`. */
export function nameFromUrl(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return "";
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1") return "local";
  if (/^\d+(?:\.\d+){3}$/.test(host)) return "";
  const labels = host.split(".").filter(Boolean);
  if (labels.length > 1) labels.pop();
  if (labels.length > 1 && /^(?:co|com|org|net|ac|gov)$/.test(labels[labels.length - 1] ?? "")) labels.pop();
  const meaningful = labels.filter((label) => !URL_NOISE_LABELS.has(label.toLowerCase()));
  return meaningful[meaningful.length - 1] ?? labels[labels.length - 1] ?? "";
}

/** Options of `docker run` that take a value, so the image can be found after them. */
const DOCKER_VALUE_OPTIONS = new Set([
  "-e", "--env", "--env-file", "-v", "--volume", "-p", "--publish", "--name", "--network", "--net", "-w", "--workdir",
  "-u", "--user", "--mount", "--entrypoint", "-l", "--label", "--platform", "--pull", "-h", "--hostname", "--add-host",
  "--cpus", "-m", "--memory", "--restart", "--runtime", "--cap-add", "--cap-drop", "--device", "--dns", "--ipc",
  "--pid", "--security-opt", "--tmpfs", "--ulimit", "--log-driver", "--log-opt", "--gpus",
]);

function firstOperand(args: readonly string[], valueOptions: ReadonlySet<string>): string | undefined {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] as string;
    if (arg === "--") return args[index + 1];
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && valueOptions.has(arg)) index++;
      continue;
    }
    return arg;
  }
  return undefined;
}

/** A name for a stdio server from its command line; `""` when nothing fits. */
export function nameFromCommand(command: string, args: readonly string[]): string {
  const base = command.split(/[\\/]/).pop()?.replace(/\.(?:cmd|exe|bat|ps1)$/i, "").toLowerCase() ?? "";
  const operand = (options: string[]) => firstOperand(args, new Set(options));
  switch (base) {
    case "npx":
    case "bunx":
    case "pnpx": {
      const pkg = operand(["-p", "--package", "-c", "--call"]);
      return pkg ? nameFromPackage(pkg) : "";
    }
    case "pnpm":
    case "yarn":
    case "bun":
    case "npm": {
      const start = args.findIndex((arg) => arg === "dlx" || arg === "exec" || arg === "x");
      const pkg = start >= 0 ? firstOperand(args.slice(start + 1), new Set(["-p", "--package"])) : undefined;
      return pkg ? nameFromPackage(pkg) : "";
    }
    case "uvx":
    case "pipx": {
      const rest = base === "pipx" && args[0] === "run" ? args.slice(1) : args;
      const pkg = firstOperand(rest, new Set(["--from", "--with", "--python", "-p", "--index-url", "--spec"]));
      return pkg ? nameFromPackage(pkg) : "";
    }
    case "uv": {
      const start = args.indexOf("run");
      const pkg = start >= 0 ? firstOperand(args.slice(start + 1), new Set(["--with", "--directory", "--python", "-p", "--from", "--project"])) : undefined;
      return pkg ? nameFromScript(pkg) : "";
    }
    case "docker":
    case "podman": {
      const start = args.indexOf("run");
      const image = start >= 0 ? firstOperand(args.slice(start + 1), DOCKER_VALUE_OPTIONS) : undefined;
      if (!image) return "";
      const last = (image.split("/").pop() ?? image).replace(/[:@].*$/, "");
      return stripMcpAffixes(last) || last;
    }
    case "python":
    case "python3":
    case "py": {
      const moduleFlag = args.indexOf("-m");
      if (moduleFlag >= 0 && args[moduleFlag + 1]) return nameFromPackage((args[moduleFlag + 1] as string).replace(/_/g, "-"));
      const script = firstOperand(args, new Set(["-X", "-W"]));
      return script ? nameFromScript(script) : "";
    }
    case "node":
    case "deno":
    case "tsx":
    case "ts-node": {
      const rest = base === "deno" && args[0] === "run" ? args.slice(1) : args;
      const script = firstOperand(rest, new Set(["-r", "--require", "--import", "--loader"]));
      return script ? nameFromScript(script) : "";
    }
    default:
      return stripMcpAffixes(base.replace(/_/g, "-")) || base;
  }
}

/** `/opt/weather/build/index.js` → `weather`, `server.py` → `server`. */
function nameFromScript(path: string): string {
  const segments = path.split(/[\\/]/).filter(Boolean);
  for (let index = segments.length - 1; index >= 0; index--) {
    const segment = (segments[index] ?? "").replace(/\.[A-Za-z0-9]+$/, "");
    if (!GENERIC_NAMES.has(segment.toLowerCase()) && segment !== "." && segment !== "..") {
      return stripMcpAffixes(segment.replace(/_/g, "-")) || segment;
    }
  }
  return "";
}
