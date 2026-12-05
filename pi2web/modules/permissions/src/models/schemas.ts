import { SettingsSchema } from "@pi2web/permissions";
import { z } from "zod";

export const PutPermissionsBody = z.object({ settings: SettingsSchema });
