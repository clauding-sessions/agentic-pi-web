// Settings › Plugins' state: the packages and standalone extensions read for a
// folder, the selection, and every change — install, remove, update, a
// switch or a whole scope's group switch, update checks, reloading the session.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sendAgentCommand } from "@/lib/api/agent";
import type { PluginPackageInfo, PluginsResponse, PluginUpdateResult } from "@/lib/api-types";
import { changePlugins, changePluginsMany, checkPluginUpdates, readPlugins } from "@/lib/api/plugins";
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { withoutKey } from "@pi2web/shared/record-keys";
import { errorMessage } from "@/lib/errors";
import {
  extensionKey,
  filteredPackagesKeptOn,
  findInstalledPackage,
  firstItemKey,
  hasItemKey,
  normalizePluginSourceInput,
  packageKey,
  packagesToSwitch,
  type PluginAction,
  type PluginScope,
} from "@/lib/settings/plugins";
import { getLastSettingsSelection, setLastSettingsSelection } from "@/lib/settings/settings-navigation";
import { projectTrustReloadKey } from "@/lib/settings/settings-ui";
import { useI18n } from "./useI18n";

/** What the last group switch left undone, shown under that scope's heading. */
export interface PluginGroupStatus {
  scope: PluginScope;
  error?: string;
  note?: string;
}

export function usePlugins({ cwd, sessionId, trust, onReloaded }: {
  cwd: string;
  sessionId: string | null;
  /** The page's trust status for `cwd`; a new decision loads the list again. */
  trust?: ProjectTrustStatus | null;
  onReloaded?: () => void;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<PluginsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(() => getLastSettingsSelection("plugins", cwd));
  const [addMode, setAddMode] = useState(false);
  const [installSource, setInstallSource] = useState("");
  const [installScope, setInstallScope] = useState<PluginScope>("global");
  /** The change running: `<action>:<package key>`, `bulk:<scope>` or `reload`. */
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [groupStatus, setGroupStatus] = useState<PluginGroupStatus | null>(null);
  const [updateStatuses, setUpdateStatuses] = useState<Record<string, PluginUpdateResult>>({});
  const [checkingUpdates, setCheckingUpdates] = useState<Set<string>>(new Set());
  const [checkingAll, setCheckingAll] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updatingAll, setUpdatingAll] = useState(false);

  const packages = useMemo(() => data?.packages ?? [], [data?.packages]);
  const standaloneExtensions = useMemo(() => data?.standaloneExtensions ?? [], [data?.standaloneExtensions]);
  const groupedPackages = useMemo(() => (
    (["project", "global"] as PluginScope[])
      .map((scope) => ({ scope, packages: packages.filter((pkg) => pkg.scope === scope) }))
      .filter((group) => group.packages.length > 0)
  ), [packages]);

  const clearMessages = useCallback(() => {
    setActionError(null);
    setActionMessage(null);
  }, []);

  const loadPlugins = useCallback(async () => {
    setLoading(true);
    setError(null);
    setGroupStatus(null);
    try {
      const next = await readPlugins(cwd);
      setData(next);
      setAddMode((current) => firstItemKey(next) === null || current);
      setSelected((current) => (current && hasItemKey(next, current) ? current : firstItemKey(next)));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    setUpdateStatuses({});
    setUpdateError(null);
    void loadPlugins();
  }, [cwd]); // eslint-disable-line react-hooks/exhaustive-deps

  // Whether project packages load, and the Project scope can be chosen, follows
  // the folder's trust, which can change while this section stays mounted
  // (hidden) in Settings: trusting from Settings › MCP. A new decision loads the
  // list again in place, keeping the selection and any update checks; the first
  // load is the effect above.
  const trustKey = projectTrustReloadKey(trust);
  const loadedTrustKeyRef = useRef(trustKey);
  useEffect(() => {
    if (loadedTrustKeyRef.current === trustKey) return;
    loadedTrustKeyRef.current = trustKey;
    void loadPlugins();
  }, [trustKey, loadPlugins]);

  useEffect(() => {
    if (selected) setLastSettingsSelection("plugins", selected, cwd);
  }, [cwd, selected]);

  const select = useCallback((key: string) => {
    setSelected(key);
    setAddMode(false);
    clearMessages();
  }, [clearMessages]);

  const openAdd = useCallback(() => {
    setAddMode(true);
    clearMessages();
  }, [clearMessages]);

  /** One package's update check, or every checkable package's without one. */
  const checkForUpdates = useCallback(async (pkg?: PluginPackageInfo) => {
    const targets = pkg ? [pkg] : packages.filter((item) => item.canCheckForUpdates);
    const keys = targets.map(packageKey);
    if (keys.length === 0) return;
    setUpdateError(null);
    setCheckingUpdates((current) => new Set([...current, ...keys]));
    if (!pkg) setCheckingAll(true);
    try {
      const updates = await checkPluginUpdates(cwd, pkg?.source, pkg?.scope);
      setUpdateStatuses((current) => ({
        ...current,
        ...Object.fromEntries(updates.map((update) => [packageKey(update), update])),
      }));
    } catch (err) {
      setUpdateError(errorMessage(err));
    } finally {
      setCheckingUpdates((current) => {
        const next = new Set(current);
        for (const key of keys) next.delete(key);
        return next;
      });
      if (!pkg) setCheckingAll(false);
    }
  }, [cwd, packages]);

  const updateAll = useCallback(async () => {
    setUpdatingAll(true);
    clearMessages();
    setUpdateError(null);
    try {
      setData(await changePlugins({ action: "update", cwd }));
      setUpdateStatuses({});
      setActionMessage(sessionId
        ? `${t("i18n.packagesUpdated")} ${t("agents.reloadRequired")}`
        : t("i18n.packagesUpdated"));
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setUpdatingAll(false);
    }
  }, [clearMessages, cwd, sessionId, t]);

  const runAction = useCallback(async (action: PluginAction, pkg: PluginPackageInfo) => {
    const key = packageKey(pkg);
    setBusyKey(`${action}:${key}`);
    clearMessages();
    setGroupStatus(null);
    try {
      const next = await changePlugins({ action, source: pkg.source, scope: pkg.scope, cwd });
      setData(next);
      if (action === "remove") {
        setSelected(firstItemKey(next));
        if (firstItemKey(next) === null) setAddMode(true);
        setActionMessage(t("i18n.packageRemoved"));
        setUpdateStatuses((current) => withoutKey(current, key));
        return;
      }
      const messages: Record<Exclude<PluginAction, "remove">, string> = {
        install: t("i18n.packageInstalled"),
        update: t("i18n.packageUpdated"),
        disable: t("i18n.packageDisabled"),
        enable: t("i18n.packageEnabled"),
      };
      setActionMessage(messages[action]);
      if (action === "update") setUpdateStatuses((current) => withoutKey(current, key));
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }, [clearMessages, cwd, t]);

  // Behaves like the package switch, for every package of one scope: the
  // confirmation appears in the package detail and the session is reloaded by
  // hand. Packages the route refuses keep their state and are named under the
  // scope's heading, and so are the filtered packages switching off leaves on.
  const setGroupPackages = useCallback(async (scope: PluginScope, groupPackages: PluginPackageInfo[], enabled: boolean) => {
    const targets = packagesToSwitch(groupPackages, enabled);
    const keptOn = enabled ? 0 : filteredPackagesKeptOn(groupPackages).length;
    const note = keptOn > 0 ? t("plugins.bulkKeptFiltered", { count: keptOn }) : undefined;
    clearMessages();
    setGroupStatus(note ? { scope, note } : null);
    if (targets.length === 0) return;
    setBusyKey(`bulk:${scope}`);
    try {
      const { results, ...plugins } = await changePluginsMany(enabled ? "enable" : "disable", cwd, targets.map(({ source }) => ({ source, scope })));
      setData(plugins);
      const failures = results.filter((result) => result.error);
      if (failures.length < results.length) {
        const message = enabled ? t("plugins.bulkEnabled") : t("plugins.bulkDisabled");
        setActionMessage(sessionId ? `${message} ${t("agents.reloadRequired")}` : message);
      }
      if (failures.length > 0) {
        setGroupStatus({
          scope,
          note,
          error: [
            t("plugins.bulkFailed", { count: failures.length, total: results.length }),
            ...failures.map((failure) => `${failure.source}: ${failure.error}`),
          ].join("\n"),
        });
      }
    } catch (err) {
      setGroupStatus({ scope, note, error: errorMessage(err) });
    } finally {
      setBusyKey(null);
    }
  }, [clearMessages, cwd, sessionId, t]);

  const install = useCallback(async () => {
    const source = normalizePluginSourceInput(installSource).trim();
    if (!source) return;
    setInstallSource(source);
    const key = `${installScope}\0${source}`;
    setBusyKey(`install:${key}`);
    clearMessages();
    setGroupStatus(null);
    try {
      const next = await changePlugins({ action: "install", source, scope: installScope, cwd });
      setData(next);
      const installed = findInstalledPackage(next.packages, source, installScope);
      setSelected(installed ? packageKey(installed) : key);
      setAddMode(false);
      setInstallSource("");
      setActionMessage(t("i18n.packageInstalled"));
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }, [clearMessages, cwd, installScope, installSource, t]);

  const reloadSession = useCallback(async () => {
    if (!sessionId) return;
    setBusyKey("reload");
    clearMessages();
    setGroupStatus(null);
    try {
      await sendAgentCommand(sessionId, { type: "reload" });
      onReloaded?.();
      await loadPlugins();
      setActionMessage(t("i18n.sessionReloaded"));
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }, [clearMessages, loadPlugins, onReloaded, sessionId, t]);

  const availableUpdateCount = Object.values(updateStatuses).filter((status) => status.state === "update-available").length;

  return {
    data,
    loading,
    error,
    packages,
    standaloneExtensions,
    groupedPackages,
    selected,
    selectedPackage: packages.find((pkg) => packageKey(pkg) === selected) ?? null,
    selectedExtension: standaloneExtensions.find((extension) => extensionKey(extension) === selected) ?? null,
    projectResourcesLoaded: data?.projectResourcesLoaded ?? true,
    addMode,
    installSource,
    installScope,
    busyKey,
    addBusy: busyKey?.startsWith("install:") ?? false,
    /** Something runs: the footer's keys and the group switches wait for it. */
    busy: loading || busyKey !== null || checkingUpdates.size > 0 || updatingAll,
    actionError,
    actionMessage,
    groupStatus,
    updateStatuses,
    availableUpdateCount,
    checkingUpdates,
    checkingAll,
    updatingAll,
    updateError,
    setInstallSource,
    setInstallScope,
    select,
    openAdd,
    loadPlugins,
    checkForUpdates,
    updateAll,
    runAction,
    setGroupPackages,
    install,
    reloadSession,
  };
}

export type PluginsController = ReturnType<typeof usePlugins>;
