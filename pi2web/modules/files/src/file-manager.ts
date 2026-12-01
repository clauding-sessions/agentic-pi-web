// "Show in Finder" and "Open in file manager" (from Pi Web's
// lib/open-in-file-manager.ts): a window on the server's own desktop, so only
// for a browser on the same machine. Linux and macOS; under WSL, Windows'
// Explorer answers through WSL's interop.
import { spawn } from "node:child_process";
import { isIP } from "node:net";
import { dirname } from "node:path";

/** Whose file manager answers: "darwin", "linux", or "win32" under WSL. */
export function fileManagerPlatform(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  return platform === "linux" && env.WSL_DISTRO_NAME?.trim() ? "win32" : platform;
}

export function isFileManagerSupported(platform: string): boolean {
  return platform === "darwin" || platform === "linux";
}

/** The Windows name of a path inside WSL: `/mnt/c/dev` is `C:\dev`, the rest `\\wsl$\<distro>\…`. */
export function windowsPathForWsl(posixPath: string, distro: string): string {
  const trimmed = posixPath.replace(/\/+$/, "") || "/";
  const mount = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(trimmed);
  if (mount) return `${(mount[1] as string).toUpperCase()}:\\${(mount[2] ?? "").replaceAll("/", "\\")}`;
  return `\\\\wsl$\\${distro}${trimmed === "/" ? "\\" : trimmed.replaceAll("/", "\\")}`;
}

/**
 * The command that opens a folder, or with `reveal` shows an entry selected
 * in its folder; never opens the entry itself (an `.app` bundle would launch).
 */
export function fileManagerCommand(platform: string, target: string, reveal: boolean): { command: string; args: string[] } | null {
  switch (platform) {
    case "darwin":
      return { command: "open", args: reveal ? ["-R", target] : [target] };
    case "win32":
      return { command: "explorer.exe", args: reveal ? ["/select,", target] : [target] };
    case "linux":
      // xdg-open has no selection: the folder holding the entry opens.
      return { command: "xdg-open", args: [reveal ? dirname(target) : target] };
    default:
      return null;
  }
}

/**
 * Whether the Host header names this machine. Client-controlled, so a
 * usability guard (a phone on the LAN raises no window on the server), not
 * access control: that is the login and the path allow-list.
 */
export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const normalized = host.trim().toLowerCase();
  const closing = normalized.indexOf("]");
  const name = normalized.startsWith("[") && closing !== -1 ? normalized.slice(1, closing) : (normalized.split(":")[0] as string);
  if (name === "localhost" || name.endsWith(".localhost") || name === "::1") return true;
  return isIP(name) === 4 && name.startsWith("127.");
}

/** Starts the file manager; resolves once it started (explorer.exe exits 1 even on success). */
export function launchFileManager(target: string, reveal: boolean, env: NodeJS.ProcessEnv, platform: string = process.platform): Promise<void> {
  const distro = platform === "linux" ? env.WSL_DISTRO_NAME?.trim() : "";
  const spec = distro ? fileManagerCommand("win32", windowsPathForWsl(target, distro), reveal) : fileManagerCommand(platform, target, reveal);
  if (!spec) return Promise.reject(new Error(`Unsupported platform: ${platform}`));
  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, { detached: true, stdio: "ignore", env });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
