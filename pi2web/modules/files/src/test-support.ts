// The files module on the fake pi, with allowed folders set by the test.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePiTestApp } from "@pi2web/server/testing";
import { createFilesModule } from "./index.ts";

type T = { after(fn: () => unknown): void };

/** `/api/files/<path>` as the web app encodes it (packages/web/lib/file-paths.ts). */
export function fileUrl(path: string, type: string, extra = ""): string {
  return `/api/files/${path.split("/").filter(Boolean).map(encodeURIComponent).join("/")}?type=${type}${extra}`;
}

export function filesApp(t: T, env: Record<string, string> = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-files-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const files = createFilesModule();
  const app = fakePiTestApp([files], { PI_CODING_AGENT_DIR: join(base, "agent"), P2W_STATE_DIR: join(base, "state"), ...env });
  t.after(() => app.processes.closeAll());
  const roots = files.roots();
  if (!roots) throw new Error("the module has no roots before its routes");
  const json = async (path: string, init?: RequestInit) => {
    const res = await app.fetch(path, init);
    return { status: res.status, data: (await res.json()) as Record<string, unknown>, headers: res.headers };
  };
  const post = (path: string, body: unknown, contentType = "application/json") =>
    json(path, { method: "POST", headers: { "content-type": contentType }, body: JSON.stringify(body) });
  return { base, roots, json, post, ...app };
}
