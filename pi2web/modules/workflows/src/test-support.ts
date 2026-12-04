// For the module's tests: the workflows module on a fresh state folder with
// one chosen project folder, and the module stopped after the test.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChosenFolders } from "@pi2web/files";
import { fakePiTestApp } from "@pi2web/server/testing";
import { createWorkflowsModule } from "./index.ts";

type T = { after(fn: () => unknown): void };

export async function workflowsApp(t: T, env: Record<string, string> = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-workflows-")));
  const project = join(base, "project");
  mkdirSync(project);
  const stateDir = join(base, "state");
  await ChosenFolders.at(stateDir).add(project);
  const module = createWorkflowsModule({ shutdownGraceMs: 0 });
  const app = fakePiTestApp([module], { P2W_STATE_DIR: stateDir, PI_CODING_AGENT_DIR: join(base, "agent"), HOME: base, ...env });
  t.after(async () => {
    await module.close?.();
    await app.processes.closeAll();
    rmSync(base, { recursive: true, force: true });
  });
  return { ...app, base, project, stateDir, module };
}

/** A workflow with a manual trigger and one Set-like step the engine runs without a network. */
export const manualWorkflow = (name = "Hello") => ({
  name,
  nodes: [{ id: "t", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} }],
  connections: {},
});
