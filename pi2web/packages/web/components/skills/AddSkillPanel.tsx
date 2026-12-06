// Settings › Skills, the add pane: the scope to install into, a skills.sh
// search, and its results, each with its install button.
import { useEffect, useRef } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useSkillSearch } from "@/hooks/useSkillSearch";
import type { SkillInstallScope, SkillSearchResult } from "@/lib/api-types";
import { shortenPath } from "@/lib/files/display-path";
import { skillInstallPath, skillScopeLabel, splitSkillPackage } from "@/lib/settings/skills";
import { ConfigDetailStack } from "../SettingsUi";
import { ConfigButton } from "../settings-ui/ConfigControls";
import { ConfigAddSourceHeading } from "../settings-ui/ConfigAddSource";
import { ConfigSaveTarget } from "../settings-ui/ConfigScope";

export function AddSkillPanel({
  cwd,
  installedPackages,
  projectResourcesLoaded,
  onInstalled,
}: {
  cwd: string;
  installedPackages: Record<SkillInstallScope, ReadonlySet<string>>;
  projectResourcesLoaded: boolean;
  onInstalled: () => void;
}) {
  const { t } = useI18n();
  const search = useSkillSearch({ cwd, installedPackages, onInstalled });
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <ConfigDetailStack className="is-full-height">
      <div style={{ display: "flex", flexDirection: "column", gap: 12, marginBottom: 20 }}>
        <ConfigAddSourceHeading
          title={t("i18n.addSkill")}
          catalogs={[{ href: "https://skills.sh", label: "skills.sh" }]}
          target={
            <ConfigSaveTarget
              value={search.scope}
              label={t("config.saveTo")}
              options={[
                { value: "global", label: skillScopeLabel("global", t) },
                { value: "project", label: skillScopeLabel("project", t), disabled: !projectResourcesLoaded },
              ]}
              path={skillInstallPath(search.scope, cwd, shortenPath)}
              disabledReason={t("trust.projectScopeUnavailable")}
              onChange={search.setScope}
            />
          }
        />

        <div style={{ display: "flex", gap: 8 }}>
          <input
            ref={inputRef}
            value={search.query}
            onChange={(e) => search.setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" && !search.searching) void search.search();
            }}
            placeholder={t("i18n.skillSearchPlaceholder")}
            style={{
              flex: 1,
              padding: "7px 10px",
              fontSize: 12,
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              color: "var(--text)",
              outline: "none",
            }}
          />
          <ConfigButton
            variant="primary"
            onClick={() => void search.search()}
            disabled={search.searching || !search.query.trim()}
          >
            {search.searching ? t("i18n.searching") : t("i18n.search")}
          </ConfigButton>
        </div>

        {search.searchError && (
          <div style={{ fontSize: 12, color: "var(--danger)" }}>{search.searchError}</div>
        )}
        {search.installError && (
          <div style={{ fontSize: 12, color: "var(--danger)", wordBreak: "break-word" }}>{search.installError}</div>
        )}
      </div>

      {search.results.length > 0 && (
        <div style={{ flex: 1, overflowY: "auto" }}>
          {search.results.map((result) => (
            <SkillSearchRow
              key={result.package}
              result={result}
              installed={search.isInstalled(result.package)}
              installing={search.installing === result.package}
              anotherInstalling={search.installing !== null}
              onInstall={() => void search.install(result.package)}
            />
          ))}
        </div>
      )}
    </ConfigDetailStack>
  );
}

/** A skills.sh result: the skill's name, its repository, installs and page, and Install. */
function SkillSearchRow({ result, installed, installing, anotherInstalling, onInstall }: {
  result: SkillSearchResult;
  installed: boolean;
  installing: boolean;
  anotherInstalling: boolean;
  onInstall: () => void;
}) {
  const { t } = useI18n();
  const { repo, skill } = splitSkillPackage(result.package);
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 14,
        padding: "12px 0",
        borderBottom: "1px solid var(--border)",
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)", marginBottom: 3 }}>
          {skill ?? repo}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-dim)" }}>
            {repo}
          </span>
          <span style={{ fontSize: 12, color: "var(--text-muted)", fontWeight: 500 }}>
            {result.installs}
          </span>
          {result.url && (
            <a
              href={result.url}
              target="_blank"
              rel="noreferrer"
              style={{ fontSize: 12, color: "var(--accent)", textDecoration: "none" }}
            >
              skills.sh ↗
            </a>
          )}
        </div>
      </div>
      <ConfigButton
        size="small"
        onClick={() => {
          if (!installed && !installing) onInstall();
        }}
        disabled={installed || installing || anotherInstalling}
        style={{
          flexShrink: 0,
          background: installed ? "rgba(34,197,94,0.1)" : "none",
          color: installed
            ? "var(--success)"
            : installing
              ? "var(--accent)"
              : "var(--text-muted)",
        }}
      >
        {installed
          ? `✓ ${t("i18n.installed")}`
          : installing
            ? t("i18n.installing")
            : t("i18n.install")}
      </ConfigButton>
    </div>
  );
}
