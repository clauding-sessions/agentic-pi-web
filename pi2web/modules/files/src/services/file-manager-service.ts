// "Open in Finder" / "Show in file manager": a project folder opened, or an
// entry shown selected in its folder. Only for a browser on this machine: the
// server must listen on loopback and the request name a loopback host (Host
// is the client's word, so this keeps a phone on the LAN from opening
// windows; access is the scope's check).
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { checkedAbsolutePath, type FileScope } from "@pi2web/files";
import { ServiceError, childEnv, isLoopbackHost } from "@pi2web/server";

/** Inside WSL `xdg-open` is rarely there; Windows' Explorer answers through WSL's interop. */
export function fileManagerPlatform(platform: string, env: NodeJS.ProcessEnv): string {
  return platform === "linux" && env.WSL_DISTRO_NAME?.trim() ? "win32" : platform;
}

/** `/mnt/c/dev` is `C:\dev`; the rest of the distro is under `\\wsl$\<distro>`. */
export function windowsPathForWsl(posixPath: string, distro: string): string {
  const trimmed = posixPath.replace(/\/+$/, "") || "/";
  const mount = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(trimmed);
  if (mount?.[1]) return `${mount[1].toUpperCase()}:\\${(mount[2] ?? "").replaceAll("/", "\\")}`;
  return `\\\\wsl$\\${distro}${trimmed === "/" ? "\\" : trimmed.replaceAll("/", "\\")}`;
}

/**
 * The command that opens a folder, or with `reveal` shows an entry selected
 * in its folder (never opens it: an `.app` bundle is shown, not launched).
 * xdg-open selects nothing, so Linux opens the folder holding the entry.
 */
export function fileManagerCommand(platform: string, target: string, reveal: boolean): { command: string; args: string[] } | null {
  if (platform === "darwin") return { command: "open", args: reveal ? ["-R", target] : [target] };
  if (platform === "win32") return { command: "explorer.exe", args: reveal ? ["/select,", target] : [target] };
  if (platform === "linux") return { command: "xdg-open", args: [reveal ? dirname(target) : target] };
  return null;
}

export interface FileManagerAvailability {
  supported: boolean;
  reason: "remote" | "unsupported-platform" | null;
}

export class FileManagerService {
  readonly platform: string;
  readonly #env = childEnv(process.env);
  readonly #scope: FileScope;
  readonly #serverHost: string;

  constructor(scope: FileScope, serverHost: string) {
    this.#scope = scope;
    this.#serverHost = serverHost;
    this.platform = fileManagerPlatform(process.platform, this.#env);
  }

  /** `requestHost`: the Host the browser named. */
  availability(requestHost: string | undefined): FileManagerAvailability {
    if (!isLoopbackHost(this.#serverHost) || !isLoopbackHost(hostName(requestHost))) return { supported: false, reason: "remote" };
    if (!fileManagerCommand(this.platform, "/", false)) return { supported: false, reason: "unsupported-platform" };
    return { supported: true, reason: null };
  }

  /** Opens `cwd`, or shows `reveal` selected; refusals use the page's reason codes as messages. */
  async open(requestHost: string | undefined, request: { cwd?: string | undefined; reveal?: string | undefined }): Promise<void> {
    const { supported, reason } = this.availability(requestHost);
    if (!supported) throw new ServiceError("forbidden", reason ?? "remote");
    const reveal = Boolean(request.reveal?.trim());
    const requested = reveal ? request.reveal : request.cwd;
    if (!requested?.trim()) throw new ServiceError("invalid", "cwd-required");
    const target = resolve(checkedAbsolutePath(requested));
    // Checked before anything is looked at: outside the scope is 403 whether or not it exists.
    if (!(await this.#scope.allows(target))) throw new ServiceError("forbidden", "access-denied");
    if (!reveal && !(await stat(target)).isDirectory()) throw new ServiceError("invalid", "not-a-directory");
    const distro = process.platform === "linux" ? (this.#env.WSL_DISTRO_NAME?.trim() ?? "") : "";
    const spec = fileManagerCommand(this.platform, distro ? windowsPathForWsl(target, distro) : target, reveal);
    if (!spec) throw new ServiceError("forbidden", "unsupported-platform");
    await new Promise<void>((done, reject) => {
      const child = spawn(spec.command, spec.args, { detached: true, stdio: "ignore", env: this.#env });
      // explorer.exe may exit with 1 on success: only a failed start counts.
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        done();
      });
    }).catch(() => {
      throw new ServiceError("failed", "The file manager could not be started");
    });
  }
}

function hostName(host: string | undefined): string {
  if (!host) return "";
  const value = host.trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1);
  return value.split(":")[0] ?? "";
}
