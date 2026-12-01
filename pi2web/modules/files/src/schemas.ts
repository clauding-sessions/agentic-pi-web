import { z } from "zod";
import { UPLOAD_CONFLICT_STRATEGIES } from "@pi2web/files";

const flag = z.enum(["0", "1"]).optional();
/** A session id as pi writes them; never a path. */
const SessionId = z.string().regex(/^[\w.-]{1,128}$/).refine((id) => id !== "." && id !== "..");

export const ReadQuery = z.object({
  type: z.enum(["list", "read", "download", "meta", "preview", "watch"]).default("list"),
  hidden: flag,
  offset: z.string().regex(/^\d{1,16}$/, "Invalid text preview offset").optional(),
  sessionId: SessionId.optional(),
  // The page that opened a watch, for the Debug panel (T10.1).
  holder: z.string().max(200).optional(),
});

export const WriteQuery = z.object({
  type: z.enum(["upload", "upload-check", "allow-link", "mkdir", "move", "delete"]).default("upload"),
  conflict: z.enum(UPLOAD_CONFLICT_STRATEGIES).default("error"),
});

const Name = z.string().min(1).max(255);
const AbsolutePath = z.string().min(1).max(4096).startsWith("/");
/** One upload path: relative, `/`-separated; validateUploadPaths checks each segment. */
const UploadPath = z.string().min(1).max(4096);
export const MAX_UPLOAD_FILES = 10_000;

export const UploadCheckBody = z.object({ paths: z.array(UploadPath).min(1).max(MAX_UPLOAD_FILES) });
export const AllowLinkBody = z.object({ target: AbsolutePath });
export const MkdirBody = z.object({ name: Name });
export const MoveBody = z.object({ destination: AbsolutePath, name: Name });

export const FileIndexQuery = z.object({
  cwd: AbsolutePath,
  q: z.string().max(10_000).optional(),
});
