import { MAX_SESSION_FOLDERS } from "@pi2web/sandbox/setting";
import { z } from "zod";

/** A preset's built-ins; the bridge refuses any name that is not one. */
export const ToolNamesSchema = z.array(z.string().regex(/^[a-z]{1,32}$/)).max(16);

/**
 * pi RPC commands the browser may send (pi's docs/rpc-commands.md). fork and clone
 * switch the process to the copy, so the route follows them (fork.ts);
 * new_session and switch_session are not sent; export_html, which writes a
 * file wherever it is told, is not either: the export route runs
 * `pi --export` (modules/sessions/src/controllers/export-routes.ts).
 */
export const FORWARDED_COMMANDS = [
  "prompt",
  "steer",
  "follow_up",
  "abort",
  "clear_queue",
  "get_state",
  "get_messages",
  "set_model",
  "cycle_model",
  "get_available_models",
  "set_thinking_level",
  "cycle_thinking_level",
  "get_available_thinking_levels",
  "set_steering_mode",
  "set_follow_up_mode",
  "compact",
  "set_auto_compaction",
  "set_auto_retry",
  "abort_retry",
  "bash",
  "abort_bash",
  "get_session_stats",
  "get_fork_messages",
  "get_entries",
  "get_tree",
  "get_last_assistant_text",
  "set_session_name",
  "get_commands",
  // Pi Web's own: the adapter or the route answers them (docs/event-adapter.md).
  "abort_compaction",
  "reload",
  "get_argument_completions",
] as const;

/** Commands that wait for model work or for pi to become idle. */
export const UNBOUNDED_COMMANDS: ReadonlySet<string> = new Set(["abort", "abort_compaction", "compact", "bash"]);

// Fields besides `type` pass through: pi validates its own commands.
export const CommandSchema = z.looseObject({ type: z.enum(FORWARDED_COMMANDS) });

export const UiResponseSchema = z.union([
  z.object({ type: z.literal("extension_ui_response"), id: z.string().min(1).max(200), value: z.string() }),
  z.object({ type: z.literal("extension_ui_response"), id: z.string().min(1).max(200), confirmed: z.boolean() }),
  z.object({ type: z.literal("extension_ui_response"), id: z.string().min(1).max(200), cancelled: z.literal(true) }),
]);

export const SessionIdSchema = z.string().regex(/^[\w.-]{1,128}$/);
/** An entry id: pi's 8 hex digits, a UUID, or a migrated legacy id. */
export const EntryIdSchema = z.string().regex(/^[\w-]{1,128}$/);

// eslint-disable-next-line no-control-regex -- a path with one cannot be bound or shown safely
const CONTROL = /[\u0000-\u001f\u007f]/;
/** A folder granted for one session only (T8.1/9): a plain absolute path, never `/`. */
const SessionFolderSchema = z.object({
  path: z.string().min(2).max(4096).refine((path) => path.startsWith("/") && !CONTROL.test(path), "must be an absolute path"),
  access: z.enum(["read", "write"]),
});
/** Without `folders`, set_sandbox keeps the session's own folders; `[]` takes them back. */
export const SandboxChoiceSchema = z.object({ enabled: z.boolean(), network: z.boolean(), folders: z.array(SessionFolderSchema).max(MAX_SESSION_FOLDERS).optional() });

export const NewSessionSchema = z.looseObject({
  cwd: z.string().min(1).max(4096),
  type: z.union([z.literal("ensure_session"), z.enum(FORWARDED_COMMANDS)]),
  // The new-session bar's choice, applied before the first command.
  provider: z.string().min(1).max(200).optional(),
  modelId: z.string().min(1).max(500).optional(),
  thinkingLevel: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).optional(),
  // The composer's tool preset (T7.4): `[]` starts the session as Chat only.
  toolNames: ToolNamesSchema.optional(),
  // The session sandbox (T8.1): started before the first command, or the session is not created.
  sandbox: SandboxChoiceSchema.optional(),
});

export const GetToolsSchema = z.object({ type: z.literal("get_tools") });
export const SetToolsSchema = z.object({ type: z.literal("set_tools"), toolNames: ToolNamesSchema.optional() });

export const GetSandboxSchema = z.object({ type: z.literal("get_sandbox") });
export const SetSandboxSchema = z.object({ type: z.literal("set_sandbox"), ...SandboxChoiceSchema.shape });

export const ForkCommandSchema = z.object({ type: z.literal("fork"), entryId: EntryIdSchema });
/** `leafId`: the branch the page shows; pi clones the branch it is on, so the two must agree. */
export const CloneCommandSchema = z.object({ type: z.literal("clone"), leafId: EntryIdSchema.nullable().optional() });

/** `summarize`: pi summarizes the branch left behind (T7.2/1). */
export const NavigateTreeSchema = z.object({ type: z.literal("navigate_tree"), targetId: EntryIdSchema, summarize: z.boolean().optional() });

const QueueMode = z.enum(["one-at-a-time", "all"]);
export const QueueModesSchema = z
  .object({ steeringMode: QueueMode.optional(), followUpMode: QueueMode.optional() })
  .refine((update) => update.steeringMode !== undefined || update.followUpMode !== undefined, "Nothing to change");
