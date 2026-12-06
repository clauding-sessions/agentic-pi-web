// The legacy `pi-subagents` extension (T7.3/9): it registers the same tool
// names as Pi2Web's built-in subagents, so with both on, pi reports a
// conflict and one of them loses its tools. Pi Web hid the extension
// (lib/subagent-extension.ts, LEGACY_SUBAGENT_PACKAGE_NAME; MIT, Copyright (c)
// 2026 agegr); Pi2Web loads what pi loads and asks the user to uninstall it,
// as a warning when a session starts. Found by pi's resolver in the session's
// folder; the answer is kept a minute per folder, so a burst of new sessions
// asks once.
import { piResources, type ProcessManager } from "@pi2web/server";
import { extensionNames } from "@pi2web/shared/extension-names";

const LEGACY_NAME = "pi-subagents";
const TTL_MS = 60_000;

interface Found {
  path: string;
  source: string;
  package: boolean;
}

/** The warning a session shows for a legacy extension that loads in its folder. */
export function legacyNotice(found: Found): string {
  const how = found.package ? `Uninstall it in Settings › Plugins (or run: pi remove ${found.source}).` : `Remove ${found.path} from pi's extensions.`;
  return `The extension "${LEGACY_NAME}" is installed (${found.package ? found.source : found.path}). It registers the same tools as Pi2Web's built-in subagents (Agent, get_subagent_result, steer_subagent), so the two conflict. ${how}`;
}

export class LegacyExtensionCheck {
  private readonly processes: ProcessManager;
  private readonly cache = new Map<string, { at: number; found: Promise<Found | undefined> }>();

  constructor(processes: ProcessManager) {
    this.processes = processes;
  }

  /** The legacy extension pi loads in `cwd`; undefined when none does or the resolver did not answer. */
  find(cwd: string, trusted: boolean): Promise<Found | undefined> {
    const key = `${trusted ? 1 : 0}:${cwd}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < TTL_MS) return cached.found;
    const found = piResources(this.processes, { cwd, trusted }).then(
      ({ resources }) => {
        const legacy = resources.find((r) => r.type === "extensions" && r.enabled && extensionNames({ path: r.path, sourceInfo: { source: r.source, origin: r.origin } }).includes(LEGACY_NAME));
        return legacy && { path: legacy.path, source: legacy.source, package: legacy.origin === "package" };
      },
      () => undefined,
    );
    if (this.cache.size > 200) this.cache.clear();
    this.cache.set(key, { at: Date.now(), found });
    return found;
  }
}
