// Every feature module, registered with one line each.
import { chatModule } from "@pi2web/module-chat";
import type { P2wModule } from "@pi2web/server";

export const MODULES: readonly P2wModule[] = [chatModule];
