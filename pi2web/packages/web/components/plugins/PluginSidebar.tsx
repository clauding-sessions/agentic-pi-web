// Settings › Plugins' list: standalone extensions, then each scope's packages
// under a group switch, and the add button below.
import type { PluginsController } from "@/hooks/usePlugins";
import { useI18n } from "@/hooks/useI18n";
import { extensionKey, packageKey, statusColor } from "@/lib/settings/plugins";
import { scopeLabel } from "@/lib/settings/settings-ui";
import {
  ConfigListAction,
  ConfigSidebar,
  ConfigSidebarGroupLabel,
  ConfigSidebarGroupStatus,
  ConfigSidebarGroupSwitch,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigStatusDot,
} from "../SettingsUi";

export function PluginSidebar({ plugins }: { plugins: PluginsController }) {
  const { t } = useI18n();
  const { loading, error, packages, standaloneExtensions, groupedPackages, addMode, selected, busyKey, groupStatus, updateStatuses } = plugins;
  return (
    <ConfigSidebar>
      <ConfigSidebarList>
        {loading ? (
          <div className="config-sidebar-message">{t("i18n.loading")}</div>
        ) : error ? (
          <div className="config-sidebar-message is-error">{error}</div>
        ) : packages.length === 0 && standaloneExtensions.length === 0 ? (
          <div className="config-sidebar-message is-empty">{t("i18n.noPlugins")}</div>
        ) : (
          <>
            {standaloneExtensions.length > 0 && (
              <div className="config-sidebar-group">
                <ConfigSidebarGroupLabel>{t("i18n.extensions")}</ConfigSidebarGroupLabel>
                {standaloneExtensions.map((extension) => {
                  const key = extensionKey(extension);
                  return (
                    <ConfigSidebarItem
                      key={key}
                      active={!addMode && selected === key}
                      title={extension.path}
                      onClick={() => plugins.select(key)}
                    >
                      <ConfigStatusDot active={extension.enabled} />
                      <ConfigSidebarText className={`is-grow${extension.enabled ? "" : " is-muted"}`}>
                        {extension.name}
                      </ConfigSidebarText>
                    </ConfigSidebarItem>
                  );
                })}
              </div>
            )}
            {groupedPackages.map((group) => {
              const enabledCount = group.packages.filter((pkg) => !pkg.disabled).length;
              const allEnabled = enabledCount === group.packages.length;
              return (
                <div key={group.scope} className="config-sidebar-group">
                  <ConfigSidebarGroupLabel
                    aside={
                      <ConfigSidebarGroupSwitch
                        enabled={enabledCount}
                        total={group.packages.length}
                        disabled={plugins.busy}
                        loading={busyKey === `bulk:${group.scope}`}
                        label={t(allEnabled ? "plugins.groupSwitchOn" : "plugins.groupSwitchOff", { group: scopeLabel(group.scope, t) })}
                        onChange={(enabled) => void plugins.setGroupPackages(group.scope, group.packages, enabled)}
                      />
                    }
                  >
                    {scopeLabel(group.scope, t)}
                  </ConfigSidebarGroupLabel>
                  {groupStatus?.scope === group.scope && (
                    <ConfigSidebarGroupStatus error={groupStatus.error} note={groupStatus.note} />
                  )}
                  {group.packages.map((pkg) => {
                    const key = packageKey(pkg);
                    return (
                      <ConfigSidebarItem
                        key={key}
                        active={!addMode && selected === key}
                        title={pkg.description ?? pkg.source}
                        onClick={() => plugins.select(key)}
                      >
                        <ConfigStatusDot active={!pkg.disabled} color={statusColor(pkg.status)} />
                        <ConfigSidebarText className={`is-grow${pkg.disabled ? " is-muted" : ""}`}>
                          {pkg.source}
                        </ConfigSidebarText>
                        {updateStatuses[key]?.state === "update-available" && (
                          <span title={t("i18n.updateAvailable")} className="skill-update-indicator">↑</span>
                        )}
                      </ConfigSidebarItem>
                    );
                  })}
                </div>
              );
            })}
          </>
        )}
      </ConfigSidebarList>
      <ConfigListAction active={addMode} onClick={plugins.openAdd}>
        {t("i18n.addPlugin")}
      </ConfigListAction>
    </ConfigSidebar>
  );
}
