// "Open in Finder" / "Show in file manager": GET /api/open-in-explorer says
// whether this browser may raise a window on the server; POST { cwd } opens
// a project folder, { reveal } shows an entry selected in its folder. Only
// for a browser on this machine: the server must listen on loopback and the
// request name a loopback host (Host is the client's word, so this keeps a
// phone on the LAN from opening windows; access is the scope's check).
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { checkedAbsolutePath, type FileScope } from "@pi2web/files";
import { childEnv, fail, isLoopbackHost, readJson, type App, type ServerContext } from "@pi2web/server";
import { OpenInFileManagerBody } from "./schemas.ts";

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

function hostName(host: string | undefined): string {
  if (!host) return "";
  const value = host.trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1);
  return value.split(":")[0] ?? "";
}

export function fileManagerRoutes(app: App, ctx: ServerContext, scope: FileScope): void {
  const env = childEnv(process.env);
  const platform = fileManagerPlatform(process.platform, env);
  const availability = (host: string | undefined) => {
    if (!isLoopbackHost(ctx.config.host) || !isLoopbackHost(hostName(host))) return { supported: false, reason: "remote" };
    if (!fileManagerCommand(platform, "/", false)) return { supported: false, reason: "unsupported-platform" };
    return { supported: true, reason: null };
  };

  app.get("/api/open-in-explorer", (c) => c.json({ ...availability(c.req.header("host")), platform }));

  app.post("/api/open-in-explorer", async (c) => {
    const { supported, reason } = availability(c.req.header("host"));
    if (!supported) fail(403, reason ?? "remote");
    const body = await readJson(c, OpenInFileManagerBody);
    const reveal = Boolean(body.reveal?.trim());
    const requested = reveal ? body.reveal : body.cwd;
    if (!requested?.trim()) fail(400, "cwd-required");
    const target = resolve(checkedAbsolutePath(requested));
    // Checked before anything is looked at: outside the scope is 403 whether or not it exists.
    if (!(await scope.allows(target))) fail(403, "access-denied");
    if (!reveal && !(await stat(target)).isDirectory()) fail(400, "not-a-directory");
    const distro = process.platform === "linux" ? (env.WSL_DISTRO_NAME?.trim() ?? "") : "";
    const spec = fileManagerCommand(platform, distro ? windowsPathForWsl(target, distro) : target, reveal);
    if (!spec) fail(403, "unsupported-platform");
    await new Promise<void>((done, reject) => {
      const child = spawn(spec.command, spec.args, { detached: true, stdio: "ignore", env });
      // explorer.exe may exit with 1 on success: only a failed start counts.
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        done();
      });
    }).catch(() => fail(500, "The file manager could not be started"));
    return c.json({ opened: true });
  });
}
