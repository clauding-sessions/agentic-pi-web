import { z } from "zod";
import { UPLOAD_CONFLICT_STRATEGIES } from "@pi2web/files";

const flag = z.enum(["0", "1"]).optional();
const SessionId = z.string().regex(/^[\w.-]{1,128}$/).refine((id) => id !== "." && id !== "..");

export const FileGetQuery = z.object({
  type: z.enum(["list", "read", "download", "meta", "preview", "watch"]).default("list"),
  sessionId: SessionId.optional(),
  offset: z.string().regex(/^\d{1,15}$/, "Invalid text preview offset").optional(),
  hidden: flag,
  inline: flag,
  /** Labels a watch in the Debug panel (T10.1); a cache buster for previews. */
  holder: z.string().max(200).optional(),
  v: z.string().max(64).optional(),
});

export const FilePostQuery = z.object({
  type: z.enum(["upload", "upload-check", "allow-link", "mkdir", "move", "delete"]).default("upload"),
  conflict: z.enum(UPLOAD_CONFLICT_STRATEGIES).default("error"),
});

const Name = z.string().min(1).max(255);
const UploadPath = z.string().min(1).max(4096);

export const UploadCheckBody = z.object({ paths: z.array(UploadPath).min(1).max(10_000) });
export const AllowLinkBody = z.object({ target: z.string().min(1).max(4096) });
export const MkdirBody = z.object({ name: Name });
export const MoveBody = z.object({ destination: z.string().min(1).max(4096), name: Name });

export const FileIndexQuery = z.object({
  cwd: z.string().min(1).max(4096).startsWith("/", "cwd must be an absolute path"),
  q: z.string().optional().transform((q) => q?.slice(0, 500) ?? ""),
});

const AbsolutePath = z.string().min(1).max(4096).startsWith("/", "must be an absolute path");

export const ValidateCwdBody = z.object({ cwd: z.string().trim().min(1, "Path is required").max(4096) });
export const BrowseQuery = z.object({ path: z.string().max(4096).optional() });
export const CreateFolderBody = z.object({ path: z.string().trim().min(1, "Parent path is required").max(4096), name: z.string().trim().min(1, "Directory name is required").max(255) });
export const OpenInExplorerBody = z.object({ cwd: AbsolutePath.optional(), reveal: AbsolutePath.optional() });
