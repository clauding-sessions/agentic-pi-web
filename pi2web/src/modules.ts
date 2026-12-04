// Every feature module, registered with one line each.
import { chatModule } from "@pi2web/module-chat";
import { filesModule } from "@pi2web/module-files";
import { gitModule } from "@pi2web/module-git";
import { permissionsModule } from "@pi2web/module-permissions";
import { sandboxModule } from "@pi2web/module-sandbox";
import { settingsModule } from "@pi2web/module-settings";
import { sessionsModule } from "@pi2web/module-sessions";
import { subagentsModule } from "@pi2web/module-subagents";
import type { P2wModule } from "@pi2web/server";

// Order matters where paths overlap: the sessions module's `/api/agent/running`
// comes before the chat module's `/api/agent/:id`.
export const MODULES: readonly P2wModule[] = [sessionsModule, chatModule, filesModule, gitModule, settingsModule, subagentsModule, permissionsModule, sandboxModule];
