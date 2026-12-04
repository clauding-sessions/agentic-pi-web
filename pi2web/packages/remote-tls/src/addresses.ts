// Where the remote listener may bind (PLAN §7.5, threat model §5.5): an
// address of the local network or of a WireGuard/Tailscale tunnel, never a
// public address and never every interface. Loopback is allowed for an SSH
// tunnel and for tests. Only IP literals: a name could resolve elsewhere later.
import { isIP } from "node:net";

function ipv4Bytes(address: string): number[] {
  return address.split(".").map(Number);
}

function isAllowedIpv4(address: string): boolean {
  const [a = -1, b = -1] = ipv4Bytes(address);
  if (a === 127) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  // 100.64.0.0/10: carrier-grade NAT, used by Tailscale and Headscale.
  return a === 100 && b >= 64 && b <= 127;
}

function isAllowedIpv6(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower === "::1") return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped?.[1]) return isAllowedIpv4(mapped[1]);
  // fc00::/7: unique local addresses (WireGuard setups use them).
  return /^f[cd][0-9a-f]{0,2}:/.test(lower);
}

export type AddressCheck = { ok: true } | { ok: false; message: string };

export function checkListenAddress(host: string): AddressCheck {
  const family = isIP(host);
  if (family === 0) return { ok: false, message: "The remote listener needs an IP address, not a host name." };
  if (host === "0.0.0.0" || host === "::") {
    return { ok: false, message: "The remote listener binds to one LAN or WireGuard address, not to every interface." };
  }
  const allowed = family === 4 ? isAllowedIpv4(host) : isAllowedIpv6(host);
  return allowed ? { ok: true } : { ok: false, message: `${host} is not a LAN or WireGuard address.` };
}
