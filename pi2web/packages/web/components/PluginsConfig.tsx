// Settings › Plugins: pi packages (npm, git, local) of the user and the
// project, and standalone extensions. State and changes are hooks/usePlugins.ts;
// this panel lays out the list, the selected item or the add pane, and the footer.
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { useI18n } from "@/hooks/useI18n";
import { usePlugins } from "@/hooks/usePlugins";
import { shortenPath } from "@/lib/files/display-path";
import { diagnosticText, packageKey, totalsSummary } from "@/lib/settings/plugins";
import { ConfigDetail, ConfigDetailStack, ConfigEmptyState, ConfigFooter, ConfigPanelShell, ConfigSplitView } from "./SettingsUi";
import { ConfigButton, ConfigFooterStatus, ConfigTrustNotice } from "./settings-ui/ConfigControls";
import { AddPluginPanel } from "./plugins/AddPluginPanel";
import { PackageDetail, StandaloneExtensionDetail } from "./plugins/PluginDetail";
import { PluginSidebar } from "./plugins/PluginSidebar";

export function PluginsConfig({
  cwd,
  sessionId,
  onClose,
  onReloaded,
  embedded = false,
  trust,
}: {
  cwd: string;
  sessionId: string | null;
  onClose: () => void;
  onReloaded?: () => void;
  embedded?: boolean;
  /** The page's trust status for `cwd`; a new decision loads the list again. */
  trust?: ProjectTrustStatus | null;
}) {
  const { t } = useI18n();
  const plugins = usePlugins({ cwd, sessionId, trust, onReloaded });
  const { data, selectedPackage, selectedExtension, availableUpdateCount } = plugins;
  const hasCheckablePackages = plugins.packages.some((pkg) => pkg.canCheckForUpdates);

  return (
    <ConfigPanelShell embedded={embedded} title={t("common.plugins")} subtitle={shortenPath(cwd)} closeLabel={t("i18n.close")} onClose={onClose}>
      {!plugins.projectResourcesLoaded && <ConfigTrustNotice message={t("trust.pluginsNotLoaded")} />}

      <ConfigSplitView>
        <PluginSidebar plugins={plugins} />
        <ConfigDetail>
          <ConfigDetailStack className="is-fill">
            {plugins.addMode ? (
              <AddPluginPanel
                cwd={cwd}
                source={plugins.installSource}
                scope={plugins.installScope}
                projectResourcesLoaded={plugins.projectResourcesLoaded}
                busy={plugins.addBusy}
                actionError={plugins.actionError}
                onSourceChange={plugins.setInstallSource}
                onScopeChange={plugins.setInstallScope}
                onInstall={plugins.install}
              />
            ) : plugins.loading ? null : selectedExtension ? (
              <StandaloneExtensionDetail extension={selectedExtension} />
            ) : selectedPackage ? (
              <PackageDetail
                key={packageKey(selectedPackage)}
                pkg={selectedPackage}
                cwd={cwd}
                busyKey={plugins.busyKey}
                actionError={plugins.actionError}
                actionMessage={plugins.actionMessage}
                sessionId={sessionId}
                updateStatus={plugins.updateStatuses[packageKey(selectedPackage)]}
                checkingUpdate={plugins.checkingUpdates.has(packageKey(selectedPackage))}
                updateError={plugins.updateError}
                onAction={plugins.runAction}
                onCheckUpdate={() => void plugins.checkForUpdates(selectedPackage)}
                onReloadSession={plugins.reloadSession}
              />
            ) : (
              <ConfigEmptyState>{t("i18n.selectPackage")}</ConfigEmptyState>
            )}
          </ConfigDetailStack>
        </ConfigDetail>
      </ConfigSplitView>

      <ConfigFooter status={
        availableUpdateCount > 0 ? (
          <span style={{ fontSize: 12, color: "var(--accent)" }}>
            {availableUpdateCount}{" "}
            {availableUpdateCount === 1 ? t("i18n.update") : t("i18n.updates")}
          </span>
        ) : data?.diagnostics.length ? (
          <ConfigFooterStatus
            tone={data.diagnostics.some((d) => d.type === "error") ? "error" : "warning"}
            summary={data.diagnostics.length === 1
              ? t("plugins.diagnostic")
              : t("plugins.diagnostics", { count: data.diagnostics.length })}
            details={data.diagnostics.map(diagnosticText)}
          />
        ) : (
          <ConfigFooterStatus summary={data ? totalsSummary(data.totals, t) : ""} />
        )}
      >
        {!embedded && <ConfigButton onClick={onClose}>{t("i18n.close")}</ConfigButton>}
        {hasCheckablePackages && (
          <ConfigButton
            variant={availableUpdateCount > 0 ? "primary" : "secondary"}
            onClick={() => void (availableUpdateCount > 0 ? plugins.updateAll() : plugins.checkForUpdates())}
            disabled={plugins.busy}
            title={availableUpdateCount > 0 ? t("i18n.updateAllPluginsHint") : undefined}
          >
            {plugins.updatingAll
              ? t("i18n.updating")
              : plugins.checkingAll
                ? t("i18n.checking")
                : availableUpdateCount > 0
                  ? `${t("i18n.updateAllPlugins")} (${availableUpdateCount})`
                  : t("i18n.checkUpdates")}
          </ConfigButton>
        )}
        <ConfigButton variant="secondary" onClick={() => void plugins.loadPlugins()} disabled={plugins.busy}>
          {t("i18n.refresh")}
        </ConfigButton>
      </ConfigFooter>
    </ConfigPanelShell>
  );
}
