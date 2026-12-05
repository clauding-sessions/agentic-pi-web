import { z } from "zod";
import { SandboxSettingsSchema } from "./sandbox-store.ts";

export const PutSandboxSettingsBody = z.object({ settings: SandboxSettingsSchema });
