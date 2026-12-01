import { z } from "zod";

const Cwd = z.string().min(1).max(4096).startsWith("/", "cwd must be an absolute path");

export const TrustQuery = z.object({ cwd: Cwd });
export const TrustBody = z.object({ cwd: Cwd });
