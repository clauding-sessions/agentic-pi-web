import { z } from "zod";

/** A session id as pi writes them (a UUID, older ones other safe names); never a path. */
export const SessionIdSchema = z.string().regex(/^[\w.-]{1,128}$/).refine((id) => id !== "." && id !== "..");
/** An entry id: pi's 8 hex digits, a UUID, or a migrated legacy id. */
export const EntryIdSchema = z.string().regex(/^[\w-]{1,128}$/);

const flag = z.enum(["0", "1"]).optional();
const present = z.string().max(10).optional();
const tail = z.coerce.number().int().min(1).optional();

export const ListQuery = z.object({ force: flag, summary: flag });
export const SearchQuery = z.object({ q: z.string().max(200, "Search query exceeds 200 characters").default("") });
export const DetailQuery = z.object({ force: flag, tree: z.enum(["summary", "full"]).optional(), tail, deferThinking: present, deferMedia: present });
export const ContextQuery = z.object({ leafId: EntryIdSchema.optional(), before: EntryIdSchema.optional(), tail, deferThinking: present, deferMedia: present });
export const BlockQuery = z.object({ blockIndex: z.coerce.number().int().min(0).max(10_000) });
export const ExportQuery = z.object({ inline: flag });
