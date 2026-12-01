import { z } from "zod";

const absolute = z.string().min(1).max(4096).refine((p) => p.startsWith("/"), "must be an absolute path");

export const StatusQuery = z.object({ cwd: absolute });
export const DiffQuery = z.object({ cwd: absolute, path: absolute });
export const WorktreesQuery = z.object({ cwd: absolute });
export const AddWorktreeBody = z.object({ cwd: absolute, branch: z.string().min(1).max(200) });
export const RemoveWorktreeBody = z.object({ cwd: absolute, path: absolute, force: z.boolean().optional() });
