"use client";

// Settings › General: the model that names a new session from its first
// message (`/api/sessions/title-settings`); the session's own model when none.
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { ModelsData } from "@/lib/models-cache";

type ModelRef = { provider: string; modelId: string };

export function TitleModelSetting() {
  const { t } = useI18n();
  const [models, setModels] = useState<ModelsData["modelList"]>([]);
  const [current, setCurrent] = useState<ModelRef | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([fetch("/api/sessions/title-settings").then((r) => r.json() as Promise<{ model: ModelRef | null }>), fetch("/api/models").then((r) => r.json() as Promise<ModelsData>)])
      .then(([settings, data]) => {
        if (cancelled) return;
        setCurrent(settings.model ?? null);
        setModels(data.modelList ?? []);
      })
      .catch(() => !cancelled && setError(t("settings.titleModelLoadFailed")));
    return () => { cancelled = true; };
  }, [t]);

  const save = async (value: string) => {
    const [provider, ...rest] = value.split("/");
    const model = value && provider ? { provider, modelId: rest.join("/") } : null;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/sessions/title-settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model }) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setCurrent(model);
    } catch {
      setError(t("settings.titleModelSaveFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (current === undefined && !error) return null;
  const selected = current ? `${current.provider}/${current.modelId}` : "";
  const known = !current || models.some((m) => m.provider === current.provider && m.id === current.modelId);
  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading"><label htmlFor="settings-title-model">{t("settings.titleModel")}</label></h3>
      <select id="settings-title-model" className="config-input" value={selected} disabled={saving} onChange={(event) => void save(event.target.value)}>
        <option value="">{t("settings.titleModelSession")}</option>
        {!known && current && <option value={selected}>{selected}</option>}
        {models.map((m) => <option key={`${m.provider}/${m.id}`} value={`${m.provider}/${m.id}`}>{`${m.providerName} · ${m.name}`}</option>)}
      </select>
      {error && <p role="alert" className="settings-general-error">{error}</p>}
    </section>
  );
}
