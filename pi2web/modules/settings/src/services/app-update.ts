// Whether a newer Pi2Web is published (B4: Pi Web asked npm about another
// project's package, `@agegr/pi-web`). Pi2Web asks about its own package by
// the name and version in its package.json, and only once it is published:
// while the package is private there is nothing to compare with, and no
// request leaves. The answer is cached 12 hours; PI_OFFLINE and
// P2W_SKIP_VERSION_CHECK turn the check off.
import { readFile } from "node:fs/promises";

export interface AppUpdateResponse {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
}

const CACHE_MS = 12 * 60 * 60 * 1000;
const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;
let cached: { at: number; answer: AppUpdateResponse } | undefined;

export function isNewerStableVersion(candidate: string, current: string): boolean {
  const a = STABLE.exec(candidate)?.slice(1).map(Number);
  const b = STABLE.exec(current)?.slice(1).map(Number);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

async function ownPackage(): Promise<{ name: string; private: boolean }> {
  const parsed = JSON.parse(await readFile(new URL("../../../../package.json", import.meta.url), "utf8")) as { name?: unknown; private?: unknown };
  return { name: typeof parsed.name === "string" ? parsed.name : "", private: parsed.private === true };
}

export async function checkAppUpdate(currentVersion: string, fetcher: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<AppUpdateResponse> {
  const none = { currentVersion, latestVersion: currentVersion, updateAvailable: false, releaseUrl: "" };
  const offline = ["1", "true", "yes"].includes((env.PI_OFFLINE ?? "").toLowerCase()) || env.P2W_SKIP_VERSION_CHECK === "1";
  const pkg = await ownPackage();
  if (offline || pkg.private || !pkg.name) return none;
  if (cached && Date.now() - cached.at < CACHE_MS && cached.answer.currentVersion === currentVersion) return cached.answer;
  const response = await fetcher(`https://registry.npmjs.org/${pkg.name.replace("/", "%2F")}/latest`, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error(`npm registry returned HTTP ${response.status}`);
  const body = (await response.json()) as { version?: unknown };
  const latestVersion = typeof body.version === "string" && STABLE.test(body.version) ? body.version : "";
  if (!latestVersion) throw new Error("npm registry returned an invalid version");
  const answer = { currentVersion, latestVersion, updateAvailable: isNewerStableVersion(latestVersion, currentVersion), releaseUrl: `https://www.npmjs.com/package/${pkg.name}/v/${latestVersion}` };
  cached = { at: Date.now(), answer };
  return answer;
}
