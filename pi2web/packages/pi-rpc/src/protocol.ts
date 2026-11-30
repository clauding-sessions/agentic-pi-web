// Record shapes from pi's docs/rpc.md, docs/rpc-commands.md and
// docs/rpc-extension-ui.md. Unknown fields pass through untouched: the server
// forwards events to the browser as pi sent them.
import { z } from "zod";

export const ResponseSchema = z.looseObject({
  type: z.literal("response"),
  id: z.string().optional(),
  command: z.string(),
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().optional(),
});
export type RpcResponse = z.infer<typeof ResponseSchema>;

export const UiRequestSchema = z.looseObject({
  type: z.literal("extension_ui_request"),
  id: z.string(),
  method: z.string(),
});
export type UiRequest = z.infer<typeof UiRequestSchema>;

/** Dialog methods block in pi until the client answers; the rest are fire-and-forget. */
export const DIALOG_METHODS: ReadonlySet<string> = new Set(["select", "confirm", "input", "editor"]);

export type UiResponse = { value: string } | { confirmed: boolean } | { cancelled: true };

export const EventSchema = z.looseObject({ type: z.string() });
export type RpcEvent = z.infer<typeof EventSchema>;

/** A command on stdin. `id` is assigned by the client. */
export type RpcCommand = { type: string } & Record<string, unknown>;

export type Inbound =
  | { kind: "response"; record: RpcResponse }
  | { kind: "ui"; record: UiRequest }
  | { kind: "event"; record: RpcEvent }
  | { kind: "invalid"; reason: string };

export function classify(line: string): Inbound {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { kind: "invalid", reason: "malformed JSON on stdout" };
  }
  const event = EventSchema.safeParse(value);
  if (!event.success) return { kind: "invalid", reason: "record without a type" };
  if (event.data.type === "response") {
    const response = ResponseSchema.safeParse(value);
    return response.success
      ? { kind: "response", record: response.data }
      : { kind: "invalid", reason: "malformed response" };
  }
  if (event.data.type === "extension_ui_request") {
    const request = UiRequestSchema.safeParse(value);
    return request.success
      ? { kind: "ui", record: request.data }
      : { kind: "invalid", reason: "malformed extension UI request" };
  }
  return { kind: "event", record: event.data };
}
