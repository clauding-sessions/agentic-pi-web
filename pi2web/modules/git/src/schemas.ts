import { z } from "zod";

/** An absolute folder or file path as the client names it; the routes check it against the allowed folders. */
const AbsolutePath = z.string().min(1).max(4096).refine((p) => p.startsWith("/"), "must be an absolute path");

export const StatusQuery = z.object({ cwd: AbsolutePath });
export const DiffQuery = z.object({ cwd: AbsolutePath, path: AbsolutePath });
export const WorktreesQuery = z.object({ cwd: AbsolutePath });
export const AddWorktreeBody = z.object({
  cwd: AbsolutePath,
  // git checks the name itself (`check-ref-format --branch`); here only its size and characters.
  branch: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((b) => ![...b].some((ch) => (ch.codePointAt(0) ?? 0) < 0x20 || ch === "\x7f"), "no control characters"),
});
export const RemoveWorktreeBody = z.object({ cwd: AbsolutePath, path: AbsolutePath, force: z.boolean().optional() });
