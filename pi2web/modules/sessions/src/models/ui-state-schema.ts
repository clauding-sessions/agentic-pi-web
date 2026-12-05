// What POST /api/sessions/ui-state accepts: one change, checked by the same
// rules the shared state applies (`@pi2web/shared/ui-state`). Lists are
// deduplicated keeping the first; unknown fields are dropped.
import { z } from "zod";
import {
  MAX_SESSION_UI_IDS_PER_REQUEST as MAX,
  isProjectString,
  isSessionId,
  isTimestamp,
  projectDisplayName,
  type SessionUiStateRequest,
} from "@pi2web/shared/ui-state";

const unique = <T>(items: T[]): T[] => [...new Set(items)];

const sessionId = z.custom<string>(isSessionId, "Expected a session id");
const projectString = z.custom<string>(isProjectString, "Expected a non-empty string of at most 4096 characters");
const ids = z.array(sessionId).min(1).max(MAX).transform(unique);
const projectKeys = (min: number) => z.array(projectString).min(min).max(MAX).transform(unique);
const timestampOrNull = z.union([z.null(), z.custom<number>(isTimestamp, "Expected a timestamp")]);

const SetFlag = z
  .object({ action: z.literal("set"), ids, pinned: z.boolean().optional(), archived: z.boolean().optional() })
  .refine((b) => (b.pinned === undefined) !== (b.archived === undefined), "Send exactly one of pinned or archived")
  .transform((b): SessionUiStateRequest =>
    b.pinned !== undefined ? { action: "set", ids: b.ids, pinned: b.pinned } : { action: "set", ids: b.ids, archived: b.archived as boolean },
  );

const Restore = z.object({
  action: z.literal("restore"),
  entries: z
    .array(z.object({ id: sessionId, pinnedAt: timestampOrNull, archivedAt: timestampOrNull }))
    .max(MAX)
    // Two prior values for one family would leave which one wins to chance.
    .refine((entries) => new Set(entries.map((e) => e.id)).size === entries.length, "entries must name each session once"),
});

const PinProject = z.object({ action: z.literal("pin-project"), projectKey: projectString, root: projectString, pinned: z.boolean() });
const AddProjects = z.object({ action: z.literal("add-projects"), keys: projectKeys(1) });
const MoveProject = z
  .object({
    action: z.literal("move-project"),
    projectKey: projectString,
    anchorKey: projectString,
    position: z.enum(["before", "after"]),
    add: projectKeys(0).default([]),
  })
  .refine((b) => b.projectKey !== b.anchorKey, "projectKey and anchorKey must differ");
const RenameProject = z.object({
  action: z.literal("rename-project"),
  projectKey: projectString,
  // Stored as projectDisplayName returns it: trimmed, empty is none.
  name: z.unknown().transform((value, ctx) => {
    const name = projectDisplayName(value);
    if (name === undefined) {
      ctx.addIssue({ code: "custom", message: "name must be null or one line of at most 80 characters" });
      return z.NEVER;
    }
    return name;
  }),
});
const Read = z.object({ action: z.literal("read"), ids });

const ACTIONS = ["set", "restore", "pin-project", "add-projects", "move-project", "rename-project", "read"] as const;
const BY_ACTION = {
  set: SetFlag,
  restore: Restore,
  "pin-project": PinProject,
  "add-projects": AddProjects,
  "move-project": MoveProject,
  "rename-project": RenameProject,
  read: Read,
} as const;

export const UiStateRequestSchema = z
  .object({ action: z.enum(ACTIONS, `action must be one of ${ACTIONS.join(", ")}`) })
  .loose()
  .transform((body, ctx): SessionUiStateRequest => {
    const parsed = BY_ACTION[body.action].safeParse(body);
    if (parsed.success) return parsed.data as SessionUiStateRequest;
    for (const issue of parsed.error.issues) ctx.addIssue({ ...issue, code: "custom" } as never);
    return z.NEVER;
  });
