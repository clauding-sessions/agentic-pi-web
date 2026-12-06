// The pi releases Pi2Web works with. The server refuses an older pi at its
// start (pi-rpc's checkPi); the bridge, inside pi, uses pi's SDK exports only
// on such a pi (packages/bridge/src/pi-sdk.ts).

/** Oldest pi release Pi2Web is tested with. */
export const MIN_PI_VERSION = "1.8.0";

/** The first `x.y.z` in a `--version` output or a `VERSION` export. */
export function parseVersion(output: string): string | undefined {
  return /(?:^|\s|v)(\d+\.\d+\.\d+)(?:[-+\s]|$)/m.exec(output)?.[1];
}

/** -1, 0 or 1, by major, minor and patch. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}
