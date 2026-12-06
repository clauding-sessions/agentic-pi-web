// Request schemas of Settings › Models: the model switches and defaults, the
// models.json editor, and the provider accounts.
import { THINKING_LEVELS } from "@pi2web/pi-config";
import { z } from "zod";

/** A provider id as pi's registry names it. */
export const ProviderId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, "Invalid provider");
/** A provider id or model id as models.json may name it; never read as an option by pi. */
export const ProviderName = z.string().trim().min(1).max(128).regex(/^[\w.@+-]+$/).refine((v) => !v.startsWith("-"));
export const ModelId = z.string().trim().min(1).max(256).regex(/^[^\s\p{Cc}]+$/u).refine((v) => !v.startsWith("-"));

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
