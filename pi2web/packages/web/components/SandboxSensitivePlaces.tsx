// Settings › Sandbox's sensitive places (T8.1/8): the ones the granted folders
// hold (start files, keys and tool folders in a folder granted for writing,
// folders of service sockets in any), each with a switch that frees it, and
// the freed entries no switch shows (patterns, places of no granted folder),
// written out. The rules are in lib/settings/sandbox.ts.
import { isGlob } from "@pi2web/shared/path-glob";
import { useI18n } from "@/hooks/useI18n";
import { freedPlaces, placesIn, type GrantedFolder, type SensitivePlace } from "@/lib/settings/sandbox";
import { ConfigButton, ConfigSwitch } from "./settings-ui/ConfigControls";

interface Props {
  sensitive: readonly SensitivePlace[];
  folders: readonly GrantedFolder[];
  freed: readonly string[];
  home: string;
  onChange: (freed: string[]) => void;
}

const shown = (path: string, home: string) => (home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path);

export function SandboxSensitivePlaces({ sensitive, folders, freed, home, onChange }: Props) {
  const { t } = useI18n();
  const held = sensitive.filter((place, index) => sensitive.findIndex((other) => other.path === place.path) === index && folders.some((folder) => placesIn(folder, [place]).length > 0));
  const freedNow = new Set(freedPlaces({ writableSensitive: [...freed] }, held).map((place) => place.path));
  const written = freed.map((entry, index) => ({ entry, index })).filter(({ entry }) => isGlob(entry) || !held.some((place) => place.path === entry));
  const setEntry = (index: number, value: string) => onChange(freed.map((entry, i) => (i === index ? value : entry)));

  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("sandbox.sensitive")}</h3>
      <p className="settings-general-description">{t("sandbox.sensitiveDescription")}</p>
      <div className="sandbox-rows" role="table" aria-label={t("sandbox.sensitive")}>
        {held.map((place) => {
          const exact = freed.includes(place.path);
          const byPattern = freedNow.has(place.path) && !exact;
          return (
            <div key={place.path} className="sandbox-row sandbox-sensitive" role="row">
              <code className="sandbox-path">{shown(place.path, home)}</code>
              <span className="sandbox-kind">{t(`sandbox.sensitive.${place.kind}`)}</span>
              <label className="sandbox-switch">
                <span>{t("sandbox.sensitiveFree")}</span>
                <ConfigSwitch
                  checked={freedNow.has(place.path)}
                  disabled={byPattern}
                  label={`${t("sandbox.sensitiveFree")}: ${shown(place.path, home)}`}
                  onChange={(free) => onChange(free ? [...freed, place.path] : freed.filter((entry) => entry !== place.path))}
                />
              </label>
            </div>
          );
        })}
        {written.map(({ entry, index }) => (
          <div key={index} className="sandbox-row sandbox-sensitive-entry" role="row">
            <input className="sandbox-path" value={entry} aria-label={t("sandbox.sensitivePattern")} placeholder={t("sandbox.sensitivePattern")} onChange={(event) => setEntry(index, event.target.value)} />
            <ConfigButton size="small" variant="ghost" aria-label={t("sandbox.removeSensitive")} title={t("sandbox.removeSensitive")} onClick={() => onChange(freed.filter((_, i) => i !== index))}>×</ConfigButton>
          </div>
        ))}
      </div>
      <div className="permissions-actions">
        <ConfigButton size="small" onClick={() => onChange([...freed, ""])}>{t("sandbox.addSensitive")}</ConfigButton>
      </div>
    </section>
  );
}
