// Settings › General, on pi's global settings.json (pi-config: pi's lock,
// only the changed key) and Pi2Web's own files:
//   GET/PUT /api/http-proxy         pi's `httpProxy` (pi applies it to its own HTTP clients)
//   GET/PUT /api/notices            pi's `notices.*`
//   GET/PUT /api/tools/settings     `defaultTools` (built-in tools, Code mode), `codemode.mode`, `codemode.inlineBudget`
//   GET/PUT /api/subagents/settings the built-in subagents switch and their limit (<agent dir>/agents/settings.json)
//   GET     /api/app-update         Pi2Web's own published version (B4)
// Open sessions see a pi setting at their next start or /reload, as in pi.
import { z } from "zod";
import { globalSettingsPath, modifySettingsFile, NOTICE_KEYS, noticesOf, readSettingsFile, type NoticeFlags, type Settings } from "@pi2web/pi-config";
import { readJson, type App, type ServerContext } from "@pi2web/server";
import { isRecord } from "@pi2web/shared/is-record";
import { checkAppUpdate } from "./app-update.ts";
import { builtinToolsOf, SETTINGS_BUILTIN_TOOLS, withBuiltinTools } from "./builtin-tools.ts";
import { CODEMODE_INLINE_BUDGET_MAX, defaultToolEntries, isCodemodeInlineBudget, readCodemodeGlobal, writeCodemodeInlineBudget, writeCodemodeMode, writeCodemodePreference } from "./codemode-settings.ts";
import { MAX_SUBAGENT_MAX_CONCURRENT, readSubagentSettings, writeSubagentSettings } from "./subagent-settings.ts";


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

export function generalRoutes(app: App, ctx: ServerContext): void {
  const agentDir = ctx.config.piAgentDir;
  const settingsPath = globalSettingsPath(agentDir);
  const fail = (error: unknown, status: 500 | 400 = 500) => Response.json({ error: error instanceof Error ? error.message : "settings.json cannot be read", reason: "internal" }, { status });

  const proxyAnswer = (proxyUrl: string | undefined) => {
    const url = proxyUrl ? new URL(proxyUrl) : undefined;
    // The saved URL may hold credentials: the address is shown without them.
    return { enabled: url !== undefined, displayAddress: url ? `${url.protocol}//${url.host}` : null, sources: proxySources(proxyUrl, process.env) };
  };
  app.get("/api/http-proxy", async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      return c.json(proxyAnswer(parseHttpProxy((await readSettingsFile(settingsPath)).httpProxy)));
    } catch (error) {
      return fail(error);
    }
  });
  app.put("/api/http-proxy", async (c) => {
    const body = await readJson(c, z.object({ enabled: z.boolean(), httpProxy: z.string().max(2048).nullish() }));
    const proxyUrl = body.enabled ? parseHttpProxy(body.httpProxy) : undefined;
    if (body.enabled && !proxyUrl) {
      return body.httpProxy == null || !body.httpProxy.trim()
        ? c.json({ reason: "proxy-required", error: "A proxy URL is required" }, 400)
        : c.json({ reason: "invalid-proxy", error: "Invalid proxy URL" }, 400);
    }
    try {
      const saved = await modifySettingsFile(settingsPath, (settings) => (parseHttpProxy(settings.httpProxy) === proxyUrl && (proxyUrl !== undefined || settings.httpProxy === undefined) ? undefined : { httpProxy: proxyUrl }));
      c.header("Cache-Control", "no-store");
      return c.json(proxyAnswer(parseHttpProxy(saved.httpProxy)));
    } catch (error) {
      return fail(error);
    }
  });

  app.get("/api/notices", async (c) => {
    try {
      return c.json({ notices: noticesShown(await readSettingsFile(settingsPath)) });
    } catch (error) {
      return fail(error);
    }
  });
  app.put("/api/notices", async (c) => {
    const body = await readJson(c, z.object({ key: z.enum(NOTICE_KEYS), shown: z.boolean() }));
    try {
      const saved = await modifySettingsFile(settingsPath, (settings) => {
        if (noticesShown(settings)[body.key] === body.shown && settings.showCacheMissNotices === undefined) return undefined;
        // pi's setNotice(): migrate the legacy key, then write the one key.
        return { notices: { ...noticesOf(settings), ...(isRecord(settings.notices) ? settings.notices : {}), [body.key]: body.shown }, showCacheMissNotices: undefined };
      });
      return c.json({ notices: noticesShown(saved) });
    } catch (error) {
      return fail(error);
    }
  });

  const toolSettings = async () => {
    const global = await readCodemodeGlobal(agentDir);
    return {
      isWindows: false,
      powerShellEnabled: false,
      builtinTools: builtinToolsOf(defaultToolEntries(global.settings)),
      codemode: global.preference ?? "automatic",
      codemodeMode: global.mode,
      codemodeInlineBudget: global.inlineBudget,
    };
  };
  app.get("/api/tools/settings", async (c) => {
    try {
      return c.json(await toolSettings());
    } catch (error) {
      return fail(error);
    }
  });
  app.put("/api/tools/settings", async (c) => {
    const body = await readJson(c, z.record(z.string(), z.unknown()));
    const keys = ["builtinTools", "codemode", "codemodeMode", "codemodeInlineBudget"].filter((key) => key in body);
    const invalid = (error: string) => c.json({ error, reason: "invalid-request" }, 400);
    if (keys.length !== 1) return invalid("Send one of builtinTools, codemode, codemodeMode or codemodeInlineBudget");
    try {
      if ("builtinTools" in body) {
        const tools = body.builtinTools;
        if (!Array.isArray(tools) || !tools.every((name) => typeof name === "string" && SETTINGS_BUILTIN_TOOLS.includes(name))) return invalid(`builtinTools must list names from ${SETTINGS_BUILTIN_TOOLS.join(", ")}`);
        await modifySettingsFile(settingsPath, (settings) => ({ defaultTools: withBuiltinTools(defaultToolEntries(settings), tools as string[]) }));
      } else if ("codemodeMode" in body) {
        if (body.codemodeMode !== "on" && body.codemodeMode !== "only") return invalid('codemodeMode must be "on" or "only"');
        await writeCodemodeMode(agentDir, body.codemodeMode);
      } else if ("codemodeInlineBudget" in body) {
        const budget = body.codemodeInlineBudget;
        if (budget !== null && !isCodemodeInlineBudget(budget)) return invalid(`codemodeInlineBudget must be a whole number from 0 to ${CODEMODE_INLINE_BUDGET_MAX}, or null`);
        await writeCodemodeInlineBudget(agentDir, budget ?? undefined);
      } else {
        if (body.codemode !== "automatic" && body.codemode !== "always") return invalid('codemode must be "automatic" or "always"');
        await writeCodemodePreference(agentDir, body.codemode);
      }
      return c.json(await toolSettings());
    } catch (error) {
      return fail(error);
    }
  });

  app.get("/api/subagents/settings", async (c) => {
    try {
      const settings = await readSubagentSettings(agentDir);
      return c.json({ enabled: settings.builtInEnabled, maxConcurrent: settings.maxConcurrent });
    } catch (error) {
      return fail(error);
    }
  });
  app.put("/api/subagents/settings", async (c) => {
    const body = await readJson(c, z.object({ enabled: z.boolean().optional(), maxConcurrent: z.number().int().min(1).max(MAX_SUBAGENT_MAX_CONCURRENT).optional() }).refine((b) => b.enabled !== undefined || b.maxConcurrent !== undefined, "enabled or maxConcurrent is required"));
    try {
      const settings = await writeSubagentSettings(agentDir, { ...(body.enabled !== undefined ? { builtInEnabled: body.enabled } : {}), ...(body.maxConcurrent !== undefined ? { maxConcurrent: body.maxConcurrent } : {}) });
      return c.json({ enabled: settings.builtInEnabled, maxConcurrent: settings.maxConcurrent });
    } catch (error) {
      return fail(error);
    }
  });

  app.get("/api/app-update", async (c) => {
    try {
      return c.json(await checkAppUpdate(ctx.version));
    } catch {
      return c.json({ error: "The npm registry could not be reached" }, 502);
    }
  });
}
