// The request bodies and ids of Settings › Remote and of a remote PC's files.
import { UPLOAD_CONFLICT_STRATEGIES } from "@pi2web/files";
import { PI_PACKAGE_COMMANDS, PackageSourceSchema } from "@pi2web/remote-protocol";
import { WireGuardKeySchema } from "@pi2web/remote-tls";
import { SCRIPT_NAMES } from "@pi2web/runner/maintenance";
import { z } from "zod";
import { BudgetSchema, MODEL_MODES } from "./model-settings.ts";


/** A device's or an invitation's id. */
export const IdSchema = z.string().regex(/^[\w-]{1,64}$/);
export const InvitationBody = z.strictObject({ minutes: z.number().int().min(1).max(10).optional() });
export const ModelModeBody = z.strictObject({ mode: z.enum(MODEL_MODES) });
/** A monthly budget for the orchestrator's models, or none. */
export const ModelBudgetBody = z.strictObject({ budget: BudgetSchema.nullable() });
export const AuditQuery = z.object({ limit: z.coerce.number().int().min(1).max(1000).catch(200) });

export const WireGuardSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  network: z.string().max(32),
  listenPort: z.number().int().min(1).max(65535),
  endpoint: z.string().max(260),
});
export type WireGuardSettings = z.infer<typeof WireGuardSettingsSchema>;

export const PeerBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(64).regex(/^[^\r\n\0]+$/),
  publicKey: z.string().trim().pipe(WireGuardKeySchema),
});
export const PeerIdSchema = z.string().regex(/^wg-[a-z0-9]{1,16}$/);

export const PiBody = z
  .strictObject({ command: z.enum(PI_PACKAGE_COMMANDS), source: PackageSourceSchema.optional() })
  .refine((b) => (b.command === "install" || b.command === "remove" ? b.source !== undefined : b.command === "update" || b.source === undefined), "Install and remove need a source; list takes none.");
export const UpdateBody = z.strictObject({ target: z.enum(["runner", "pi"]) });
export const ScriptNameSchema = z.enum(SCRIPT_NAMES);

// A remote PC's files and Git: the local routes' queries.
export const FileQuery = z.object({
  type: z.enum(["list", "read", "download", "meta", "preview", "watch"]).default("list"),
  hidden: z.enum(["0", "1"]).optional(),
  offset: z.string().regex(/^\d{1,15}$/).optional(),
});
export const CwdQuery = z.object({ cwd: z.string().min(1).max(4200) });
export const DiffQuery = z.object({ cwd: z.string().min(1).max(4200), path: z.string().min(1).max(4200) });
export const BrowseQuery = z.object({ path: z.string().max(4200).optional() });

// Changing a remote PC's files and worktrees (T12.4/3): the local routes' bodies.
const MAX_PATH = 4200;
const entryName = z.string().min(1).max(255);
export const WriteQuery = z.object({
  type: z.enum(["upload", "upload-check", "allow-link", "mkdir", "move", "delete"]).default("upload"),
  conflict: z.enum(UPLOAD_CONFLICT_STRATEGIES).default("error"),
});
export const MkdirBody = z.object({ name: entryName });
export const MoveBody = z.object({ destination: z.string().min(1).max(MAX_PATH), name: entryName });
export const DeleteBody = z.object({}).passthrough();
export const UploadCheckBody = z.object({ paths: z.array(z.string().max(MAX_PATH)).max(10_000) });
export const FileIndexQuery = z.object({
  cwd: z.string().min(1).max(MAX_PATH),
  q: z.string().optional().transform((q) => q?.slice(0, 500) ?? ""),
});
export const AddWorktreeBody = z.object({ cwd: z.string().min(1).max(MAX_PATH), branch: z.string().min(1).max(200) });
export const RemoveWorktreeBody = z.object({ cwd: z.string().min(1).max(MAX_PATH), path: z.string().min(1).max(MAX_PATH), force: z.boolean().optional() });
