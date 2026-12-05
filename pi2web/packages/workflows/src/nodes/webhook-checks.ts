// Checks a webhook request must pass: constant-time comparison, the IP allow-list (IPv4, IPv6,
// CIDR) and HMAC signatures (generic and Stripe); plus the JSON reply a rejection sends.
import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { hmacSettings } from "../credentials/types.ts";
import type { WebhookRequestData, WebhookResponse } from "../trigger-node-types.ts";

const STRIPE_TOLERANCE_S = 300;

export function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

function ipv4ToNumber(ip: string): number | null {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  const [a = 0, b = 0, c = 0, d = 0] = parts;
  return ((a << 24) >>> 0) + (b << 16) + (c << 8) + d;
}

function expandIpv6(ip: string): number[] | null {
  const [head = "", tail] = ip.split("::");
  const parse = (part: string) => (part ? part.split(":").map((group) => parseInt(group, 16)) : []);
  const left = parse(head);
  const right = tail === undefined ? [] : parse(tail);
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (tail === undefined && missing !== 0)) return null;
  const groups = [...left, ...Array(missing).fill(0), ...right];
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}

/** Whether `ip` lies in one of the CIDR ranges (or equals one of the addresses). */
export function ipAllowed(ip: string, list: readonly string[]): boolean {
  const address = ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  for (const raw of list) {
    const [range, bitsText] = raw.trim().split("/");
    if (!range) continue;
    if (isIP(range) === 4 && isIP(address) === 4) {
      const bits = bitsText === undefined ? 32 : Number(bitsText);
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      const rangeNumber = ipv4ToNumber(range);
      const addressNumber = ipv4ToNumber(address);
      if (rangeNumber === null || addressNumber === null) continue;
      if (((rangeNumber & mask) >>> 0) === ((addressNumber & mask) >>> 0)) return true;
    } else if (isIP(range) === 6 && isIP(address) === 6) {
      const bits = bitsText === undefined ? 128 : Number(bitsText);
      const a = expandIpv6(range);
      const b = expandIpv6(address);
      if (!a || !b) continue;
      let matched = true;
      for (let bit = 0; bit < bits && matched; bit += 16) {
        const take = Math.min(16, bits - bit);
        const mask = (0xffff << (16 - take)) & 0xffff;
        matched = ((a[bit / 16] ?? 0) & mask) === ((b[bit / 16] ?? 0) & mask);
      }
      if (matched) return true;
    }
  }
  return false;
}

/** Verifies a body signature; returns the header to mask, or a rejection. */
export function verifyHmac(data: Record<string, unknown>, request: Pick<WebhookRequestData, "headers" | "rawBody">, now = Date.now()): { header: string } | { reject: WebhookResponse } {
  const settings = hmacSettings(data);
  if (!settings.secret) return { reject: json(500, { message: "The HMAC credential has no secret" }) };
  const received = request.headers[settings.header];
  if (!received) return { reject: json(401, { message: `Missing ${settings.header} header` }) };
  if (settings.stripe) {
    const parts = Object.fromEntries(received.split(",").map((part) => part.split("=").map((piece) => piece.trim())).filter((pair) => pair.length === 2)) as Record<string, string>;
    const timestamp = Number(parts.t);
    const signature = parts.v1;
    if (!Number.isFinite(timestamp) || !signature) return { reject: json(401, { message: "Malformed Stripe-Signature" }) };
    if (Math.abs(now / 1000 - timestamp) > STRIPE_TOLERANCE_S) return { reject: json(401, { message: "Signature timestamp outside the tolerance" }) };
    const expected = createHmac("sha256", settings.secret).update(`${parts.t}.`).update(request.rawBody).digest("hex");
    return constantTimeEqual(expected, signature) ? { header: settings.header } : { reject: json(403, { message: "Invalid signature" }) };
  }
  const expected = settings.prefix + createHmac(settings.algorithm, settings.secret).update(request.rawBody).digest(settings.encoding);
  return constantTimeEqual(expected, received.trim()) ? { header: settings.header } : { reject: json(403, { message: "Invalid signature" }) };
}

export function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).map((entry) => entry.trim()).filter(Boolean);
  return String(value ?? "").split(/[\s,]+/).map((entry) => entry.trim()).filter(Boolean);
}

export function json(status: number, body: unknown): WebhookResponse {
  return { status, body };
}
