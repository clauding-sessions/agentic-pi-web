/**
 * A unique id for something that lives in this page (a draft, a notice, a node). `crypto.randomUUID`
 * exists only in a secure context, and Pi2Web may be opened over plain HTTP on a LAN: then the time
 * and two random parts stand in.
 */
export function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
