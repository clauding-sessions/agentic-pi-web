// Request bodies of Settings › Models.
import { THINKING_LEVELS } from "@pi2web/pi-config";
import { z } from "zod";

export const Ref = z.string().min(1).max(512);
export const Rename = z.object({ from: Ref, to: Ref });
export const OptionalCwd = z.string().max(4096).optional();
export const EnabledEdit = z.discriminatedUnion("op", [
  z.object({ op: z.literal("models"), cwd: OptionalCwd, enabled: z.boolean(), refs: z.array(Ref).max(10_000) }),
  z.object({ op: z.literal("provider"), cwd: OptionalCwd, enabled: z.boolean(), provider: Ref }),
  z.object({ op: z.literal("clear"), cwd: OptionalCwd }),
  z.object({ op: z.literal("prune"), cwd: OptionalCwd }),
  z.object({
    op: z.literal("resync"),
    cwd: OptionalCwd,
    renames: z.array(Rename).max(1_000),
    modelRenames: z.array(Rename).max(10_000).default([]),
    fullyEnabled: z.array(Ref).max(1_000).default([]),
  }),
]);
export const DefaultEdit = z
  .object({ cwd: OptionalCwd, provider: Ref.optional(), modelId: Ref.optional(), thinkingLevel: z.enum(THINKING_LEVELS).optional() })
  .refine((b) => (b.provider === undefined) === (b.modelId === undefined) && (b.provider !== undefined || b.thinkingLevel !== undefined));
export type EnabledEditBody = z.infer<typeof EnabledEdit>;
export type DefaultEditBody = z.infer<typeof DefaultEdit>;
