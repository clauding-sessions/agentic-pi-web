// Subagents (T7.3, PLAN §8 E33): Settings › Agents' profiles, and the
// children the bridge's `Agent` tool starts. Every pi the server starts gets
// the subagent requests answered on its bridge; only a session the Settings
// switch allows registers the tools (tool-calls.ts).
import { TO_SERVER } from "@pi2web/bridge";
import type { P2wModule } from "@pi2web/server";
import { profileRoutes } from "./profile-routes.ts";
import { SubagentRuns } from "./runs.ts";
import { SubagentTools } from "./tool-calls.ts";

export { SubagentRuns } from "./runs.ts";

export function createSubagentsModule(): P2wModule {
  return {
    name: "subagents",
    routes(app, ctx) {
      profileRoutes(app, ctx);
      const runs = new SubagentRuns(ctx);
      const tools = new SubagentTools(ctx, runs);
      ctx.processes.activeSubagents = () => runs.going();
      ctx.processes.onStart((proc) => {
        proc.bridge?.handle(TO_SERVER.subagentTools, () => tools.config(proc));
        proc.bridge?.handle(TO_SERVER.subagentCall, (params) => tools.call(proc, params));
        proc.bridge?.handle(TO_SERVER.subagentCancel, (params) => tools.cancel(proc, params));
      });
    },
  };
}

export const subagentsModule: P2wModule = createSubagentsModule();
