// Settings › General, on pi's global settings.json (pi-config: pi's lock,
// only the changed key) and Pi2Web's own files: pi's `httpProxy` and
// `notices.*`, the tool defaults (built-in tools, Code mode), the built-in
// subagents, and Pi2Web's own published version (B4). Open sessions see a pi
// setting at their next start or /reload, as in pi. A file that cannot be
// read is refused with its own message (reason `internal`).
import { globalSettingsPath, MAX_SUBAGENT_MAX_CONCURRENT, modifySettingsFile, noticesOf, readSettingsFile, readSubagentSettings, writeSubagentSettings, type NoticeFlags, type Settings } from "@pi2web/pi-config";
import { ServiceError } from "@pi2web/server";
import { isRecord } from "@pi2web/shared/is-record";
import { checkAppUpdate } from "./app-update.ts";
import { builtinToolsOf, SETTINGS_BUILTIN_TOOLS, withBuiltinTools } from "./builtin-tools.ts";
import { CODEMODE_INLINE_BUDGET_MAX, defaultToolEntries, isCodemodeInlineBudget, readCodemodeGlobal, writeCodemodeInlineBudget, writeCodemodeMode, writeCodemodePreference } from "./codemode-settings.ts";

export { MAX_SUBAGENT_MAX_CONCURRENT };

export type NoticeKey = keyof NoticeFlags;

export class GeneralSettings {
  readonly #agentDir: string;
  readonly #settingsPath: string;
  readonly #version: string;

  constructor(agentDir: string, version: string) {
    this.#agentDir = agentDir;
    this.#settingsPath = globalSettingsPath(agentDir);
    this.#version = version;
  }

  /** Whether pi uses a proxy, its address without credentials, and where each scheme's proxy comes from. */
  httpProxy() {
    return settingsFile(async () => proxyView(parseHttpProxy((await readSettingsFile(this.#settingsPath)).httpProxy)));
  }

  async setHttpProxy(enabled: boolean, value: string | null | undefined) {
    const proxyUrl = enabled ? parseHttpProxy(value) : undefined;
    if (enabled && !proxyUrl) {
      throw value == null || !value.trim()
        ? new ServiceError("invalid", "A proxy URL is required", { reason: "proxy-required" })
        : new ServiceError("invalid", "Invalid proxy URL", { reason: "invalid-proxy" });
    }
    return settingsFile(async () => {
      const saved = await modifySettingsFile(this.#settingsPath, (settings) =>
        parseHttpProxy(settings.httpProxy) === proxyUrl && (proxyUrl !== undefined || settings.httpProxy === undefined) ? undefined : { httpProxy: proxyUrl },
      );
      return proxyView(parseHttpProxy(saved.httpProxy));
    });
  }

  notices() {
    return settingsFile(async () => noticesShown(await readSettingsFile(this.#settingsPath)));
  }

  /** pi's setNotice(): migrate the legacy key, then write the one key. */
  setNotice(key: NoticeKey, shown: boolean) {
    return settingsFile(async () => {
      const saved = await modifySettingsFile(this.#settingsPath, (settings) => {
        if (noticesShown(settings)[key] === shown && settings.showCacheMissNotices === undefined) return undefined;
        return { notices: { ...noticesOf(settings), ...(isRecord(settings.notices) ? settings.notices : {}), [key]: shown }, showCacheMissNotices: undefined };
      });
      return noticesShown(saved);
    });
  }

  tools() {
    return settingsFile(async () => {
      const global = await readCodemodeGlobal(this.#agentDir);
      return {
        isWindows: false,
        powerShellEnabled: false,
        builtinTools: builtinToolsOf(defaultToolEntries(global.settings)),
        codemode: global.preference ?? "automatic",
        codemodeMode: global.mode,
        codemodeInlineBudget: global.inlineBudget,
      };
    });
  }

  /** Changes one of `builtinTools`, `codemode`, `codemodeMode` or `codemodeInlineBudget`; the tool settings afterwards. */
  async setTools(change: Record<string, unknown>) {
    const keys = ["builtinTools", "codemode", "codemodeMode", "codemodeInlineBudget"].filter((key) => key in change);
    if (keys.length !== 1) throw invalid("Send one of builtinTools, codemode, codemodeMode or codemodeInlineBudget");
    const agentDir = this.#agentDir;
    if ("builtinTools" in change) {
      const tools = change.builtinTools;
      if (!Array.isArray(tools) || !tools.every((name) => typeof name === "string" && SETTINGS_BUILTIN_TOOLS.includes(name))) throw invalid(`builtinTools must list names from ${SETTINGS_BUILTIN_TOOLS.join(", ")}`);
      await settingsFile(() => modifySettingsFile(this.#settingsPath, (settings) => ({ defaultTools: withBuiltinTools(defaultToolEntries(settings), tools as string[]) })));
    } else if ("codemodeMode" in change) {
      const mode = change.codemodeMode;
      if (mode !== "on" && mode !== "only") throw invalid('codemodeMode must be "on" or "only"');
      await settingsFile(() => writeCodemodeMode(agentDir, mode));
    } else if ("codemodeInlineBudget" in change) {
      const budget = change.codemodeInlineBudget;
      if (budget !== null && !isCodemodeInlineBudget(budget)) throw invalid(`codemodeInlineBudget must be a whole number from 0 to ${CODEMODE_INLINE_BUDGET_MAX}, or null`);
      await settingsFile(() => writeCodemodeInlineBudget(agentDir, budget ?? undefined));
    } else {
      const preference = change.codemode;
      if (preference !== "automatic" && preference !== "always") throw invalid('codemode must be "automatic" or "always"');
      await settingsFile(() => writeCodemodePreference(agentDir, preference));
    }
    return this.tools();
  }

  subagents() {
    return settingsFile(async () => subagentsView(await readSubagentSettings(this.#agentDir)));
  }

  setSubagents(change: { enabled?: boolean | undefined; maxConcurrent?: number | undefined }) {
    return settingsFile(async () =>
      subagentsView(
        await writeSubagentSettings(this.#agentDir, {
          ...(change.enabled !== undefined ? { builtInEnabled: change.enabled } : {}),
          ...(change.maxConcurrent !== undefined ? { maxConcurrent: change.maxConcurrent } : {}),
        }),
      ),
    );
  }

  /** This installation's version and the newest published one. */
  async appUpdate() {
    try {
      return await checkAppUpdate(this.#version);
    } catch {
      throw new ServiceError("upstream", "The npm registry could not be reached");
    }
  }
}

/** pi's accepted proxy URL: http(s) with an origin only, or socks with a host. */
export function parseHttpProxy(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol === "http:" || url.protocol === "https:") {
      if (url.pathname !== "/" || url.search || url.hash) return undefined;
    } else if ((url.protocol !== "socks5:" && url.protocol !== "socks:") || !url.hostname) return undefined;
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    return value.trim();
  } catch {
    return undefined;
  }
}

/** The saved URL may hold credentials: the address is shown without them. */
function proxyView(proxyUrl: string | undefined) {
  const url = proxyUrl ? new URL(proxyUrl) : undefined;
  return { enabled: url !== undefined, displayAddress: url ? `${url.protocol}//${url.host}` : null, sources: proxySources(proxyUrl, process.env) };
}

/** Which proxy pi's HTTP clients use: the environment's `http(s)_proxy` wins over the setting. */
function proxySources(proxyUrl: string | undefined, env: NodeJS.ProcessEnv): { http: string; https: string } {
  const source = (variable: "http_proxy" | "https_proxy") => {
    if (env[variable] !== undefined) return { url: env[variable], label: variable };
    if (env[variable.toUpperCase()] !== undefined) return { url: env[variable.toUpperCase()], label: variable.toUpperCase() };
    return { url: proxyUrl, label: "settings" };
  };
  const http = source("http_proxy");
  const https = source("https_proxy");
  const httpLabel = http.url ? http.label : "direct";
  return { http: httpLabel, https: https.url ? https.label : httpLabel };
}

/** The global notices as Settings shows them: every key, off unless set. */
const noticesShown = (settings: Settings): NoticeFlags => ({ cacheMisses: false, cacheWarming: false, compactionCosts: false, reasoningDrops: false, ...noticesOf(settings) });

const subagentsView = (settings: { builtInEnabled: boolean; maxConcurrent: number }) => ({ enabled: settings.builtInEnabled, maxConcurrent: settings.maxConcurrent });

const invalid = (message: string) => new ServiceError("invalid", message, { reason: "invalid-request" });

/** A settings file that cannot be read or written is refused with its own message. */
async function settingsFile<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError("failed", error instanceof Error ? error.message : "settings.json cannot be read", { reason: "internal" });
  }
}
