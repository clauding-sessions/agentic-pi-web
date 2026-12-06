/**
 * A random v4 UUID for something this page creates (a draft, a notice, a workflow node's webhook
 * path). `crypto.randomUUID` exists only in a secure context, and Pi2Web may be opened over plain
 * HTTP on a LAN; `crypto.getRandomValues` exists there too, so the id stays as unguessable.
 */
export function randomId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 9562 variant
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
