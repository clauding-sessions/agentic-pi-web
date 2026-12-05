import { z } from "zod";
import { UPLOAD_CONFLICT_STRATEGIES } from "@pi2web/files";

const flag = z.enum(["0", "1"]).optional();
// Labels and cache breakers the page adds; never used for access.
const label = z.string().max(200).optional();

export const ReadQuery = z.object({
  type: z.enum(["list", "read", "download", "meta", "preview", "watch"]).default("list"),
  hidden: flag,
  offset: z.string().regex(/^\d{1,15}$/, "Invalid offset").optional(),
  sessionId: label,
  holder: label,
  v: label,
});

export const WriteQuery = z.object({
  type: z.enum(["upload", "upload-check", "allow-link", "mkdir", "move", "delete"]).default("upload"),
  conflict: z.enum(UPLOAD_CONFLICT_STRATEGIES).default("error"),
});

const MAX_PATH = 4096;
const name = z.string().min(1).max(255);

export const MkdirBody = z.object({ name });
export const MoveBody = z.object({ destination: z.string().min(1).max(MAX_PATH), name });
export const DeleteBody = z.object({}).passthrough();
export const AllowLinkBody = z.object({ target: z.string().min(1).max(MAX_PATH) });
export const UploadCheckBody = z.object({ paths: z.array(z.string().max(MAX_PATH)).max(10_000) });

export const FileIndexQuery = z.object({
  cwd: z.string().min(1).max(MAX_PATH),
  q: z.string().optional().transform((q) => q?.slice(0, 500) ?? ""),
});

export const ValidateBody = z.object({ cwd: z.string().min(1, "Path is required").max(MAX_PATH) });
export const BrowseQuery = z.object({ path: z.string().max(MAX_PATH).optional() });
export const CreateFolderBody = z.object({ path: z.string().min(1).max(MAX_PATH), name: z.string().min(1).max(255) });
export const OpenInFileManagerBody = z.object({ cwd: z.string().max(MAX_PATH).optional(), reveal: z.string().max(MAX_PATH).optional() });
