// Settings › Plugins, the add pane: a package source and the scope to install it in.
import { useI18n } from "@/hooks/useI18n";
import { ConfigButton } from "../settings-ui/ConfigControls";
import { ConfigAddSourcePanel } from "../settings-ui/ConfigAddSource";
import { ConfigSaveTarget } from "../settings-ui/ConfigScope";
import { scopeLabel } from "@/lib/settings/settings-ui";
import { installLocation, normalizePluginSourceInput, PLUGIN_SOURCE_EXAMPLES, type PluginScope } from "@/lib/settings/plugins";

export function AddPluginPanel({
  cwd,
  source,
  scope,
  projectResourcesLoaded,
  busy,
  actionError,
  onSourceChange,
  onScopeChange,
  onInstall,
}: {
  cwd: string;
  source: string;
  scope: PluginScope;
  projectResourcesLoaded: boolean;
  busy: boolean;
  actionError: string | null;
  onSourceChange: (value: string) => void;
  onScopeChange: (scope: PluginScope) => void;
  onInstall: () => void;
}) {
  const { t } = useI18n();

  return (
    <ConfigAddSourcePanel
      title={t("i18n.addPlugin")}
      catalogs={[{
        href: "https://pi.dev/packages",
        label: "pi.dev/packages",
        icon: (
          <svg width="28" height="28" viewBox="0 0 800 800" aria-hidden="true" focusable="false">
            <path
              fill="#000"
              fillRule="evenodd"
              d="M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z"
            />
            <path fill="#000" d="M517.36 400H634.72V634.72H517.36Z" />
          </svg>
        ),
      }]}
      target={
        <ConfigSaveTarget
          value={scope}
          label={t("config.saveTo")}
          options={[
            { value: "global", label: scopeLabel("global", t) },
            { value: "project", label: scopeLabel("project", t), disabled: !projectResourcesLoaded },
          ]}
          path={installLocation(scope, cwd)}
          disabledReason={t("trust.projectScopeUnavailable")}
          onChange={onScopeChange}
        />
      }
      inputLabel={t("config.source")}
      inputId="plugin-source"
      placeholder="npm:@scope/package"
      value={source}
      canSubmit={!busy && Boolean(source.trim())}
      normalizeValue={normalizePluginSourceInput}
      onValueChange={onSourceChange}
      onSubmit={onInstall}
      examplesLabel={t("config.examples")}
      examples={PLUGIN_SOURCE_EXAMPLES}
      error={actionError}
    >
      <ConfigButton
        variant="primary"
        onClick={onInstall}
        disabled={busy || !source.trim()}
        className="is-pushed-right"
      >
        {busy ? t("i18n.installing") : t("i18n.install")}
      </ConfigButton>
    </ConfigAddSourcePanel>
  );
}
