// Every feature module, registered with one line each.
import { chatModule } from "@pi2web/module-chat";
import { filesModule } from "@pi2web/module-files";
import { gitModule } from "@pi2web/module-git";
import { sessionsModule } from "@pi2web/module-sessions";
import { settingsModule } from "@pi2web/module-settings";
import type { P2wModule } from "@pi2web/server";

// Order matters where paths overlap: the sessions module's `/api/agent/running`
// comes before the chat module's `/api/agent/:id`.
export const MODULES: readonly P2wModule[] = [sessionsModule, chatModule, filesModule, gitModule, settingsModule];
