// For the module's tests: a project folder that is a chosen root, the app on
// the fake pi, and paths in the form the page sends them.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ChosenFolders } from "@pi2web/files";
import { fakePiTestApp } from "@pi2web/server/testing";
import { filesModule } from "./index.ts";

type T = { after(fn: () => unknown): void };

export async function filesApp(t: T) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-files-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "project");
  mkdirSync(root);
  const stateDir = join(base, "state");
  await ChosenFolders.at(stateDir).add(root);
  const { call, raw, processes } = fakePiTestApp([filesModule], { P2W_STATE_DIR: stateDir, PI_CODING_AGENT_DIR: join(base, "agent"), HOME: base });
  t.after(() => processes.closeAll());
  const write = (path: string, content: string | Uint8Array = "") => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  return { base, root, stateDir, call, raw, write };
}

/** `/api/files/<path>` as `encodeFilePathForApi()` builds it. */
export const filesUrl = (path: string, query = "") =>
  `/api/files/${path.split("/").filter(Boolean).map(encodeURIComponent).join("/")}${query ? `?${query}` : ""}`;
