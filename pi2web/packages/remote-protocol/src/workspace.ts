// Control methods of protocol 1.2 (T12.4): what the orchestrator's UI reads
// of a remote PC besides its running sessions: the PC's session list and a
// session file, the file tree and file contents, Git status and diffs. Every
// path is one the runner checks against its allowed folders; reads come in
// chunks that fit a control frame, the orchestrator puts them together.
import { z } from "zod";
import { ReceivedSchema, RemotePathSchema, SessionIdSchema } from "./common.ts";
import { LIMITS } from "./limits.ts";

const IsoDate = z.string().max(40);
const Size = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** Raw bytes as base64; a chunk holds at most LIMITS.readChunkBytes. */
const Base64Chunk = z
  .string()
  .max(Math.ceil(LIMITS.readChunkBytes / 3) * 4)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/);
const Name = z.string().min(1).max(255).refine((name) => !name.includes("/") && !name.includes("\0") && name !== "." && name !== "..", "file name");

/** The search's hits per PC and the text kept on each side of one (the search itself keeps 80 characters and a title). */
export const SEARCH_RESULTS = 30;
const SEARCH_SNIPPET_CHARS = 400;

export const RemoteSessionSummarySchema = z.strictObject({
  sessionId: SessionIdSchema,
  cwd: RemotePathSchema,
  name: z.string().max(200).optional(),
  created: IsoDate,
  modified: IsoDate,
  messageCount: Size,
  /** The first user message, cut to 200 characters. */
  firstMessage: z.string().max(200),
  parentSessionId: SessionIdSchema.optional(),
});
export type RemoteSessionSummary = z.infer<typeof RemoteSessionSummarySchema>;

export const RemoteEntrySchema = z.strictObject({
  name: Name,
  isDir: z.boolean(),
  size: Size,
  modified: IsoDate,
  hidden: z.enum(["ignored", "excluded"]).optional(),
});

const GitStatusKind = z.enum(["modified", "added", "deleted", "renamed", "untracked", "conflict"]);

export const RemoteGitStatusSchema = z.strictObject({
  isGitRepository: z.boolean(),
  repositoryRoot: RemotePathSchema.nullable(),
  files: z
    .array(
      z.strictObject({
        filePath: RemotePathSchema,
        status: GitStatusKind,
        code: z.enum(["M", "A", "D", "R", "U", "C"]),
        indexStatus: z.string().max(2),
        worktreeStatus: z.string().max(2),
      }),
    )
    .max(LIMITS.listEntries),
  additions: Size,
  deletions: Size,
});

/** One hit of `sessions.search`: where in which session, and the text around it (pi2web's search rules, @pi2web/session-files). */
export const RemoteSearchHitSchema = z.strictObject({
  sessionId: SessionIdSchema,
  entryId: z.string().max(64).optional(),
  blockIndex: z.number().int().min(0).max(100_000),
  titleMatch: z.boolean().optional(),
  before: z.string().max(SEARCH_SNIPPET_CHARS),
  match: z.string().max(SEARCH_SNIPPET_CHARS),
  after: z.string().max(SEARCH_SNIPPET_CHARS),
});
export type RemoteSearchHit = z.infer<typeof RemoteSearchHitSchema>;

export const WORKSPACE_METHODS = {
  /** The sessions of the PC that work in its allowed folders, newest first. */
  "sessions.list": {
    since: 2,
    params: z.strictObject({}),
    result: z.strictObject({ sessions: z.array(RemoteSessionSummarySchema).max(LIMITS.sessionList), truncated: z.boolean() }),
  },
  /** A chunk of a listed session's file, from `offset`; `size` is the file's size when read. */
  "session.read": {
    since: 2,
    params: z.strictObject({ sessionId: SessionIdSchema, offset: ReceivedSchema }),
    result: z.strictObject({ data: Base64Chunk, size: Size, eof: z.boolean() }),
  },
  "files.list": {
    since: 2,
    params: z.strictObject({ path: RemotePathSchema, hidden: z.boolean() }),
    result: z.strictObject({ entries: z.array(RemoteEntrySchema).max(LIMITS.listEntries), truncated: z.boolean() }),
  },
  /** The file's text preview from `offset`, as the local viewer reads it (packages/files readTextPreviewChunk). */
  "files.text": {
    since: 2,
    params: z.strictObject({ path: RemotePathSchema, offset: ReceivedSchema }),
    result: z.strictObject({
      content: z.string().max(LIMITS.readChunkBytes * 2),
      nextOffset: Size,
      truncated: z.boolean(),
      binary: z.boolean(),
      size: Size,
      mtime: IsoDate,
    }),
  },
  /** Raw bytes of a file (an image for the viewer, a download), from `offset`. */
  "files.bytes": {
    since: 2,
    params: z.strictObject({ path: RemotePathSchema, offset: ReceivedSchema }),
    result: z.strictObject({ data: Base64Chunk, size: Size, mtime: IsoDate, eof: z.boolean() }),
  },
  "git.status": {
    since: 2,
    params: z.strictObject({ cwd: RemotePathSchema }),
    result: RemoteGitStatusSchema,
  },
  "git.diff": {
    since: 2,
    params: z.strictObject({ cwd: RemotePathSchema, path: RemotePathSchema }),
    result: z.strictObject({ supported: z.boolean(), status: GitStatusKind.optional(), patch: z.string().max(LIMITS.readChunkBytes).optional() }),
  },
  /** The sidebar's search through the messages of the sessions in the allowed folders (1.5, T12.4/13). */
  "sessions.search": {
    since: 5,
    params: z.strictObject({ query: z.string().trim().min(1).max(200) }),
    result: z.strictObject({ results: z.array(RemoteSearchHitSchema).max(SEARCH_RESULTS), truncated: z.boolean() }),
  },
} as const;
