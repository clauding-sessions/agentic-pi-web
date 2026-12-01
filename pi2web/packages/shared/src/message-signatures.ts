import { isRecord } from "./is-record.ts";
const SIGNATURE_FIELDS = ["thinkingSignature", "textSignature", "thoughtSignature"] as const;

/** Provider signatures belong to model context, not browser display copies. */
export function withoutContentSignatures<T>(block: T): T {
  if (!isRecord(block) || !SIGNATURE_FIELDS.some((field) => Object.hasOwn(block, field))) return block;
  return Object.fromEntries(Object.entries(block).filter(([key]) => !(SIGNATURE_FIELDS as readonly string[]).includes(key))) as T;
}

export function withoutMessageSignatures<T>(message: T): T {
  if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content)) return message;
  let changed = false;
  const content = message.content.map((block: unknown) => {
    const projected = withoutContentSignatures(block);
    changed ||= projected !== block;
    return projected;
  });
  return changed ? { ...message, content } as T : message;
}
