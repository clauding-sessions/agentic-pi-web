// Whether a newer Pi2Web is published (GET /api/app-update), asked once per
// page. Every fresh composer mounts the header again (each move of the
// new-session bar does), and a link that turned up late each time would
// lengthen the versions line under the reader's eyes; from the second header
// on `foundAppUpdate()` has it for the first paint.
import type { AppUpdateResponse } from "../api-types";

let check: Promise<AppUpdateResponse | null> | null = null;
let found: AppUpdateResponse | null = null;

/** The update found by an earlier check on this page, if any. */
export function foundAppUpdate(): AppUpdateResponse | null {
  return found;
}

/** The newer version with its release link, or null; a failed check is asked again next time. */
export function checkAppUpdate(): Promise<AppUpdateResponse | null> {
  check ??= fetch("/api/app-update")
    .then(async (response) => {
      if (!response.ok) return null;
      const result = await response.json() as AppUpdateResponse;
      return result.updateAvailable && result.latestVersion && result.releaseUrl ? result : null;
    })
    .then((result) => {
      found = result;
      return result;
    })
    .catch(() => {
      // Update checks are best-effort and must not interrupt a new session.
      check = null;
      return null;
    });
  return check;
}
