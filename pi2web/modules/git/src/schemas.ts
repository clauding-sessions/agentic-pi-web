import { z } from "zod";

const AbsolutePath = z.string().min(1).max(4096).startsWith("/", "must be an absolute path");

export const StatusQuery = z.object({ cwd: AbsolutePath });
export const DiffQuery = z.object({ cwd: AbsolutePath, path: AbsolutePath });
export const WorktreesQuery = z.object({ cwd: AbsolutePath });
export const AddWorktreeBody = z.object({ cwd: AbsolutePath, branch: z.string().min(1).max(250) });
export const RemoveWorktreeBody = z.object({ cwd: AbsolutePath, path: AbsolutePath, force: z.boolean().optional() });
