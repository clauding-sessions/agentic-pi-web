// Control methods of protocol 1.6 (T12.4/3): writing in a remote PC's allowed
// folders from the orchestrator's file tree (new folder, move or rename,
// delete, upload in chunks), the `@` menu's file index, and Git worktrees
// whose folder lies in an allowed folder. The runner checks every path as it
// does for reads (its allowed folders, links resolved, the protected folders
// out) and records each change in its audit log.
import { z } from "zod";
import { ReceivedSchema, RemotePathSchema } from "./common.ts";
import { LIMITS } from "./limits.ts";

const Name = z.string().min(1).max(255).refine((name) => !name.includes("/") && !name.includes("\0") && name !== "." && name !== "..", "file name");
/** A file's place below the upload's folder, `/`-separated (the local upload's rule decides the rest). */
const UploadPath = z.string().min(1).max(1024).refine((path) => !path.startsWith("/") && !path.includes("\0"), "relative path");
const Base64Chunk = z
  .string()
  .max(Math.ceil(LIMITS.readChunkBytes / 3) * 4)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/);
const WorktreeSchema = z.strictObject({ path: RemotePathSchema, branch: z.string().max(255).nullable(), isMain: z.boolean() });

/** Upload paths per `files.uploadCheck`: the orchestrator asks in batches. */
export const UPLOAD_CHECK_PATHS = 200;
/** Characters of the `@` index's paths in one answer: it must fit a control frame. */
export const FILE_INDEX_CHARS = 600 * 1024;

export const WORKSPACE_WRITE_METHODS = {
  "files.mkdir": {
    since: 6,
    params: z.strictObject({ parent: RemotePathSchema, name: Name }),
    result: z.strictObject({ path: RemotePathSchema }),
  },
  /** Moves an entry into `destination` under `name` (a rename keeps its folder); never replaces. */
  "files.move": {
    since: 6,
    params: z.strictObject({ path: RemotePathSchema, destination: RemotePathSchema, name: Name }),
    result: z.strictObject({ path: RemotePathSchema }),
  },
  /** Deletes a file or a folder with everything in it; there is no trash. */
  "files.delete": {
    since: 6,
    params: z.strictObject({ path: RemotePathSchema }),
    result: z.strictObject({}),
  },
  /** Which of `paths` exist in `folder` already, and which of them an upload cannot replace (folders, links). */
  "files.uploadCheck": {
    since: 6,
    params: z.strictObject({ folder: RemotePathSchema, paths: z.array(UploadPath).min(1).max(UPLOAD_CHECK_PATHS) }),
    result: z.strictObject({ conflicts: z.array(UploadPath).max(UPLOAD_CHECK_PATHS), nonReplaceable: z.array(UploadPath).max(UPLOAD_CHECK_PATHS) }),
  },
  /**
   * One chunk of one uploaded file, in order from offset 0; the file appears at
   * its place only with the `last` chunk (new, or replacing a regular file when
   * `replace`). An upload left unfinished is dropped after a while.
   */
  "files.upload": {
    since: 6,
    params: z.strictObject({
      folder: RemotePathSchema,
      path: UploadPath,
      uploadId: z.string().regex(/^[\w-]{8,64}$/),
      offset: ReceivedSchema,
      data: Base64Chunk,
      last: z.boolean(),
      replace: z.boolean(),
    }),
    result: z.strictObject({}),
  },
  /** The `@` menu's files of a folder, relative and `/`-separated (Git's list in a work tree, else a walk). */
  "files.index": {
    since: 6,
    params: z.strictObject({ cwd: RemotePathSchema }),
    result: z.strictObject({ files: z.array(z.string().max(LIMITS.pathChars)).max(50_000), truncated: z.boolean() }),
  },
  /** The folder's repository and its worktrees inside the allowed folders. */
  "worktree.list": {
    since: 6,
    params: z.strictObject({ cwd: RemotePathSchema }),
    result: z.strictObject({ isGit: z.boolean(), mainPath: RemotePathSchema.nullable(), currentPath: RemotePathSchema.nullable(), worktrees: z.array(WorktreeSchema).max(1000) }),
  },
  /** A worktree for `branch` beside the repository (`<repo>-worktrees/<branch>`), only when that lies in an allowed folder. */
  "worktree.add": {
    since: 6,
    params: z.strictObject({ cwd: RemotePathSchema, branch: z.string().trim().min(1).max(255) }),
    result: z.strictObject({ path: RemotePathSchema, branch: z.string().max(255) }),
  },
  /** Removes a linked worktree; a dirty one only with `force` (refused as `conflict` otherwise). */
  "worktree.remove": {
    since: 6,
    params: z.strictObject({ cwd: RemotePathSchema, path: RemotePathSchema, force: z.boolean() }),
    result: z.strictObject({}),
  },
} as const;

export type WorkspaceWriteMethod = keyof typeof WORKSPACE_WRITE_METHODS;
