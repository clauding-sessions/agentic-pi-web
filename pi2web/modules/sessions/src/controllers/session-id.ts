import { fail } from "@pi2web/server";
import { SessionIdSchema } from "../models/schemas.ts";

/** The `:id` of a session route, checked; 400 for anything that is not a session id. */
export function sessionIdOf(id: string): string {
  const parsed = SessionIdSchema.safeParse(id);
  if (!parsed.success) fail(400, "Invalid session id");
  return parsed.data;
}
