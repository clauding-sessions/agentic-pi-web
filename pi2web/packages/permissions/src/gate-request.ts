// What both permission gates (the server's, modules/permissions, and the
// runner's) read from a bridge and show in its dialog: the checked call and
// the settled dialog, per Zod, and the dialog's title.
import { z } from "zod";

export const CheckRequest = z.object({
  toolCallId: z.string().min(1).max(512),
  toolName: z.string().min(1).max(256),
  command: z.string().max(1_000_000).optional(),
  path: z.string().max(16_384).optional(),
  /** The session is sandboxed and the tool runs outside it (T8.1/1). */
  outsideSandbox: z.boolean().optional(),
});
export type CheckRequest = z.infer<typeof CheckRequest>;

export const SettledRequest = z.object({ token: z.string().regex(/^[0-9a-f]{32}$/), remember: z.boolean() });

const SHOWN = 2_000;

/** A command or path as the dialog shows it: bounded, its control characters made visible. */
export function shownSubject(subject: string): string {
  // eslint-disable-next-line no-control-regex -- the point is to find them
  const text = subject.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
}

/** The asked call's dialog text; a tool outside the sandbox says so. */
export function askTitle(toolName: string, subject: string | undefined, outsideSandbox: boolean): string {
  const question = outsideSandbox ? `Allow ${toolName} outside the sandbox?` : `Allow ${toolName}?`;
  return subject === undefined ? question : `${question}\n\n${shownSubject(subject)}`;
}
