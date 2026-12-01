// "Show in Finder" / "Open in file manager": a window on the server's own
// screen, so only for a browser on the same machine. GET /api/open-in-explorer
// says whether it is offered; POST { cwd } opens a project folder,
// POST { reveal } shows an entry selected in its folder (never opens it: an
// `.app` bundle would launch). Both paths pass the file API's check.
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { getConnInfo } from "@hono/node-server/conninfo";
import { FileAccessError, accessDenied, sessionFileRoots } from "@pi2web/file-access";
import { isLoopbackHost, readJson, type App, type ServerContext } from "@pi2web/server";
import type { Context } from "hono";
import { answer } from "./paths.ts";
import { OpenInExplorerBody } from "./schemas.ts";

/** Under WSL `process.platform` is "linux" but Windows' Explorer answers, through WSL's interop. */
export function fileManagerPlatform(platform: string, env: NodeJS.ProcessEnv): string {
  return platform === "linux" && env.WSL_DISTRO_NAME?.trim() ? "win32" : platform;
}

/** `/mnt/c/dev` is `C:\dev`; the rest of the distro is `\\wsl$\<distro>\…`. */
export function windowsPathForWsl(posixPath: string, distro: string): string {
  const trimmed = posixPath.replace(/\/+$/, "") || "/";
  const mount = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(trimmed);
  if (mount) return `${(mount[1] ?? "").toUpperCase()}:\\${(mount[2] ?? "").replaceAll("/", "\\")}`;
  return `\\\\wsl$\\${distro}${trimmed === "/" ? "\\" : trimmed.replaceAll("/", "\\")}`;
}

/** The command for the platform; null where there is none. `reveal` selects the entry instead of opening it. */
export function fileManagerCommand(platform: string, target: string, reveal: boolean): { command: string; args: string[] } | null {
  switch (platform) {
    case "darwin":
      return { command: "open", args: reveal ? ["-R", target] : [target] };
    case "win32":
      return { command: "explorer.exe", args: reveal ? ["/select,", target] : [target] };
    case "linux":
      // xdg-open selects nothing: the folder holding the entry opens.
      return { command: "xdg-open", args: [reveal ? dirname(target) : target] };
    default:
      return null;
  }
}

/**
 * Whether the browser sits on this machine: the connection comes from a
 * loopback address and the Host names one. Host alone is the client's word;
 * the peer alone is a reverse proxy's on the same host.
 */
function isLocalBrowser(c: Context): boolean {
  let peer: string | undefined;
  try {
    peer = getConnInfo(c).remote.address;
  } catch {
    peer = undefined;
  }
  const loopbackPeer = peer !== undefined && (peer === "::1" || /^(::ffff:)?127\./.test(peer));
  return loopbackPeer && isLoopbackHost(c.req.header("host") ?? "");
}

function launch(command: string, args: string[]): Promise<void> {
  return new Promise((resolveLaunch, reject) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    // explorer.exe may exit 1 on success: only a failed spawn counts.
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolveLaunch();
    });
  });
}

export function explorerRoutes(app: App, ctx: ServerContext, env: NodeJS.ProcessEnv = process.env): void {
  const roots = sessionFileRoots(ctx);
  const platform = fileManagerPlatform(process.platform, env);
  const availability = (c: Context) => {
    if (!isLocalBrowser(c)) return { supported: false, reason: "remote" };
    if (!fileManagerCommand(platform, "/", false)) return { supported: false, reason: "unsupported-platform" };
    return { supported: true, reason: null };
  };

  app.get("/api/open-in-explorer", (c) => c.json({ ...availability(c), platform }));

  app.post("/api/open-in-explorer", (c) =>
    answer(c, async () => {
      const { supported, reason } = availability(c);
      if (!supported) return c.json({ error: reason }, 403);
      const body = await readJson(c, OpenInExplorerBody);
      const reveal = typeof body.reveal === "string" && body.reveal.trim() !== "";
      const requested = reveal ? body.reveal : body.cwd;
      if (!requested?.trim()) return c.json({ error: "cwd-required" }, 400);
      // Checked before the path is touched: outside the folders is 403 whether or not it exists.
      const target = await roots.locate(resolve(requested));
      if (target === undefined) throw accessDenied();
      const s = await stat(target).catch(() => undefined);
      if (!s) throw new FileAccessError(404, "Not found");
      if (!reveal && !s.isDirectory()) return c.json({ error: "not-a-directory" }, 400);
      const distro = env.WSL_DISTRO_NAME?.trim();
      const spec = fileManagerCommand(platform, distro ? windowsPathForWsl(target, distro) : target, reveal);
      if (!spec) return c.json({ error: "unsupported-platform" }, 403);
      await launch(spec.command, spec.args).catch(() => {
        throw new FileAccessError(400, "The file manager could not be started");
      });
      return c.json({ opened: true });
    }),
  );
}
