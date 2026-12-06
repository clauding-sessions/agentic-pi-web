// Every feature module, registered with one line each. Where one module needs
// another's data (the workflow editor lists agent profiles and skills), it is
// handed over here: modules do not import each other.
import { createChatModule } from "@pi2web/module-chat";
import { filesModule } from "@pi2web/module-files";
import { gitModule } from "@pi2web/module-git";
import { notifyModule, pushNotifier } from "@pi2web/module-notify";
import { permissionsModule } from "@pi2web/module-permissions";
import { remoteModule } from "@pi2web/module-remote";
import { projectSandboxDefault, sandboxModule } from "@pi2web/module-sandbox";
import { createSettingsModule } from "@pi2web/module-settings";
import { PluginLister } from "@pi2web/module-settings/plugin-list";
import { SkillLister } from "@pi2web/module-settings/skill-list";
import { sessionOperations, sessionsModule } from "@pi2web/module-sessions";
import { ProfileError, subagentsModule, workflowAgentProfiles } from "@pi2web/module-subagents";
import { ProfileRefusal, createWorkflowsModule, shutdownGraceFromEnv, type AgentProfiles } from "@pi2web/module-workflows";
import type { P2wModule, ServerContext } from "@pi2web/server";

/** The subagents module's profiles as the workflow routes read and save them. */
function agentProfiles(ctx: ServerContext): AgentProfiles {
  const profiles = workflowAgentProfiles(ctx.config.piAgentDir);
  return {
    list: profiles.list,
    planProfiles: profiles.list,
    sources: profiles.sources,
    subagentsEnabled: profiles.subagentsEnabled,
    save: async (cwd, scope, profile) => {
      try {
        const saved = await profiles.save(cwd, scope, profile);
        return { name: saved.name, scope: saved.scope };
      } catch (error) {
        if (error instanceof ProfileError) throw new ProfileRefusal(error.message);
        throw error;
      }
    },
  };
}

/** Settings › Plugins tells the workflows module of a package change, per server (T9.5/4). */
const packageListeners = new WeakMap<ServerContext, Set<() => void>>();
const listenersOf = (ctx: ServerContext) => {
  let set = packageListeners.get(ctx);
  if (!set) packageListeners.set(ctx, (set = new Set()));
  return set;
};
const settingsModule = createSettingsModule({ packagesChanged: (ctx) => listenersOf(ctx).forEach((listener) => listener()) });

const workflowsModule = createWorkflowsModule({
  onPackagesChanged: (ctx, listener) => listenersOf(ctx).add(listener),
  agentProfiles,
  skills: (ctx) => {
    const lister = new SkillLister(ctx);
    return async (cwd) => (await lister.list(cwd)).skills;
  },
  sessions: sessionOperations,
  // Global packages the user installed in Settings › Plugins; disabled or missing ones stay out.
  packages: async (ctx) => {
    const listed = await new PluginLister(ctx).list(ctx.config.home);
    return listed.packages
      .filter((entry) => entry.scope === "global" && !entry.disabled && entry.status !== "missing" && entry.installedPath)
      .map((entry) => ({ dir: entry.installedPath as string, source: entry.source }));
  },
  // Pi Notify, error workflows and approvals reach the browsers' push subscriptions (T10.1).
  notify: (ctx) => (notification) => pushNotifier(ctx).notify(notification),
  shutdownGraceMs: shutdownGraceFromEnv(),
});

// A new session that names no sandbox choice gets its project's (T8.1/11).
const chatModule = createChatModule({ sandboxDefault: projectSandboxDefault });

// Order matters where paths overlap: the remote module answers files, Git and
// folders of a remote PC and hands every local path on, so it comes first;
// the sessions module's `/api/agent/running` comes before the chat module's
// `/api/agent/:id`.
export const MODULES: readonly P2wModule[] = [
  remoteModule,
  sessionsModule,
  chatModule,
  filesModule,
  gitModule,
  settingsModule,
  subagentsModule,
  permissionsModule,
  sandboxModule,
  notifyModule,
  workflowsModule,
];
