// Subagents (T7.3, PLAN §8 E33): Settings › Agents' profiles, and the
// children the bridge's `Agent` tool starts. Every pi the server starts gets
// the subagent requests answered on its bridge; only a session the Settings
// switch allows registers the tools (tool-calls.ts).
import { TO_SERVER } from "@pi2web/bridge";
import type { P2wModule } from "@pi2web/server";
import { readSubagentSettingsSync } from "@pi2web/module-settings/subagent-settings";
import { profileRoutes, profileSource } from "./profile-routes.ts";
import { saveProfile, type ProfileInput } from "./profile-save.ts";
import { listProfileSources, listProfilesSync, type SubagentProfile, type SubagentWritableScope } from "./profiles.ts";
import { SubagentRuns } from "./runs.ts";
import { SubagentTools } from "./tool-calls.ts";

export { SubagentRuns } from "./runs.ts";
export type { ProfileInput, SubagentProfile, SubagentWritableScope };
export { ProfileError } from "./profile-save.ts";

/**
 * The profiles as the workflow module uses them (src/modules.ts hands this
 * over; modules do not import each other). `list` is synchronous because the
 * workflow engine checks profiles while it validates.
 */
export function workflowAgentProfiles(agentDir: string) {
  return {
    list: (cwd: string, projectTrusted: boolean): SubagentProfile[] =>
      listProfilesSync({ agentDir, disabledBuiltIns: readSubagentSettingsSync(agentDir).disabledBuiltIns }, cwd, projectTrusted),
    sources: async (cwd: string): Promise<SubagentProfile[]> => listProfileSources(await profileSource(agentDir), cwd),
    save: (cwd: string, scope: SubagentWritableScope, profile: ProfileInput): Promise<SubagentProfile> => saveProfile(agentDir, cwd, scope, profile),
    subagentsEnabled: (): boolean => readSubagentSettingsSync(agentDir).builtInEnabled,
  };
}

export function createSubagentsModule(): P2wModule {
  return {
    name: "subagents",
    routes(app, ctx) {
      profileRoutes(app, ctx);
      const runs = new SubagentRuns(ctx);
      const tools = new SubagentTools(ctx, runs);
      ctx.processes.activeSubagents = () => runs.going();
      ctx.debug.add({ subagentRuns: () => runs.debugRuns() });
      ctx.processes.onStart((proc) => {
        proc.bridge?.handle(TO_SERVER.subagentTools, () => tools.config(proc));
        proc.bridge?.handle(TO_SERVER.subagentCall, (params) => tools.call(proc, params));
        proc.bridge?.handle(TO_SERVER.subagentCancel, (params) => tools.cancel(proc, params));
      });
    },
  };
}

export const subagentsModule: P2wModule = createSubagentsModule();
