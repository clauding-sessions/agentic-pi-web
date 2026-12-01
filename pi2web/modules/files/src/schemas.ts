import { z } from "zod";
import { MAX_UPLOAD_FILES, UPLOAD_CONFLICT_STRATEGIES } from "@pi2web/file-access";

const flag = z.enum(["0", "1"]).optional();
/** A path as the client names it: absolute, bounded. The file API checks it further. */
const FilePath = z.string().min(1).max(4096);
/** A path inside an upload folder (`folder/sub/name`). */
const UploadPath = z.string().max(4096);
/** pi's session ids: UUIDs. */
const SessionId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

export const ReadQuery = z.object({
  type: z.enum(["list", "read", "download", "meta", "preview", "watch"]).default("list"),
  // A link from the chat names its session; an id that is not one is simply not used.
  sessionId: z.string().max(128).optional().transform((id) => (id && SessionId.safeParse(id).success ? id : undefined)),
  offset: z.string().regex(/^\d{1,15}$/, "Invalid text preview offset").optional(),
  hidden: flag,
  // Labels the watch in the Debug panel; the value is never used otherwise.
  holder: z.string().max(200).optional(),
  // The viewer adds a counter so the browser loads a new copy.
  v: z.string().max(40).optional(),
});

export const WriteQuery = z.object({
  type: z.enum(["upload", "upload-check", "allow-link", "mkdir", "move", "delete"]).default("upload"),
  conflict: z.enum(UPLOAD_CONFLICT_STRATEGIES).default("error"),
});

export const AllowLinkBody = z.object({ target: FilePath });
export const MkdirBody = z.object({ name: z.string().max(255) });
export const MoveBody = z.object({ destination: FilePath, name: z.string().max(255) });
export const UploadCheckBody = z.object({ paths: z.array(UploadPath).max(MAX_UPLOAD_FILES) });

export const FileIndexQuery = z.object({
  cwd: FilePath,
  q: z.string().optional().transform((q) => (q ?? "").slice(0, 500)),
});

export const ValidateBody = z.object({ cwd: z.string().max(4096).refine((p) => p.trim() !== "", "Path is required") });
export const BrowseQuery = z.object({ path: z.string().max(4096).optional().transform((p) => p?.trim() || undefined) });
export const CreateFolderBody = z.object({ path: z.string().min(1).max(4096), name: z.string().min(1).max(255) });
export const OpenInExplorerBody = z.object({ cwd: z.string().max(4096).optional(), reveal: z.string().max(4096).optional() });
