import { fail } from "@pi2web/server";
import type { z } from "zod";
import { IdSchema } from "../models/schemas.ts";

/** A path parameter that must be an id of the given form (a device's or an invitation's by default). */
export function idParam(value: string | undefined, schema: z.ZodType<string> = IdSchema): string {
  const parsed = schema.safeParse(value);
  if (!parsed.success) fail(400, "Invalid id.");
  return parsed.data;
}
