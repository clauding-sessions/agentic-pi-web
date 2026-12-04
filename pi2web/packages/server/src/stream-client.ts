// Who opened an event stream, for the Debug panel's badge titles (Pi Web's
// lib/stream-client.ts): the connection's address and a short browser and
// system label. A label, never an identity: nothing here decides access, and
// the raw user agent is never kept, only the label read from it. Pi2Web has
// no proxy in front, so the address is the socket's, not `x-forwarded-for`.

/** Longer than any IPv6 text with a zone; a longer value is not an address. */
const MAX_ADDRESS_LENGTH = 64;

/** The socket's address, IPv4-mapped IPv6 shortened ("::ffff:10.0.0.2" → "10.0.0.2"); null when unknown. */
export function streamAddress(remoteAddress: string | null | undefined): string | null {
  const value = remoteAddress?.trim() ?? "";
  if (!value || value.length > MAX_ADDRESS_LENGTH || !/^[0-9A-Za-z.:%[\]_-]+$/.test(value)) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);
  return mapped?.[1] ?? value;
}

// Order matters: Edge and Opera also say Chrome, Chrome also says Safari, iOS browsers say Safari.
const BROWSERS: readonly [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, "Edge"],
  [/\bOPR\/|\bOpera\b/, "Opera"],
  [/\bFirefox\/|\bFxiOS\//, "Firefox"],
  [/\bChrome\/|\bCriOS\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
];

// iPhones and iPads before the system says Mac (an iPad asking for desktop sites says Macintosh).
const SYSTEMS: readonly [RegExp, string][] = [
  [/\b(?:iPhone|iPad|iPod)\b/, "iOS"],
  [/\bAndroid\b/, "Android"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bWindows\b/, "Windows"],
  [/\bMacintosh\b|\bMac OS X\b/, "macOS"],
  [/\bLinux\b/, "Linux"],
];

/** "Chrome · macOS", "Safari · iOS"; null when the user agent names neither. */
export function streamClientLabel(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const parts = [browser, system].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : null;
}
