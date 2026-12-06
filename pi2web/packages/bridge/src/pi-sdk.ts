// pi's SDK (`@earendil-works/pi-coding-agent`), as pi resolves it for the
// extensions it loads. The bridge uses its exports only where they close a
// gap of the RPC protocol, and only on a pi Pi2Web is tested with: on an older
// one the import is refused, so no export is used with another meaning.
import { MIN_PI_VERSION, compareVersions, parseVersion } from "@pi2web/shared/pi-version";

/** pi's SDK, typed as the caller's view of it; refused on a pi older than MIN_PI_VERSION. */
export async function importPiSdk<T extends { VERSION: string }>(load: () => Promise<unknown> = () => import("@earendil-works/pi-coding-agent")): Promise<T> {
  const sdk = (await load()) as T;
  const version = typeof sdk.VERSION === "string" ? parseVersion(sdk.VERSION) : undefined;
  if (!version || compareVersions(version, MIN_PI_VERSION) < 0) throw new Error(`pi ${String(sdk.VERSION)} is older than ${MIN_PI_VERSION}, which Pi2Web needs`);
  return sdk;
}
