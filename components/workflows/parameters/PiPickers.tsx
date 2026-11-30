"use client";

// [agentic-fork] Pi Web's own pickers for workflow parameters (06 §3): the chat's ModelSelector for
// `loadOptionsMethod: "models"` and the DirectoryPicker for project folders
// (`loadOptionsMethod: "projects"`), so a node is configured the way a chat is.

import { useContext, useEffect, useState } from "react";
import { DirectoryPicker } from "@/components/DirectoryPicker";
import { ModelSelector, type ModelSelectorOption } from "@/components/ModelSelector";
import { useI18n } from "@/hooks/useI18n";
import { OptionsCwdContext } from "./dynamic-options";
import { WfIcon } from "../icons";

const modelCache = new Map<string, Promise<ModelSelectorOption[]>>();

function loadModelOptions(cwd: string): Promise<ModelSelectorOption[]> {
  let pending = modelCache.get(cwd);
  if (!pending) {
    // A folder Pi Web may not use (403) still gets the global list; the node reports the folder.
    pending = fetch(`/api/models${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`)
      .then((response) => (response.ok ? response.json() : cwd ? fetch("/api/models").then((global) => (global.ok ? global.json() : {})) : {}))
      .then((body: { modelList?: { id: string; name: string; provider: string; providerName?: string }[] }) => (body.modelList ?? []).map((model) => ({
        provider: model.provider,
        ...(model.providerName ? { providerName: model.providerName } : {}),
        modelId: model.id,
        name: model.name,
      })))
      .catch(() => {
        modelCache.delete(cwd);
        return [];
      });
    modelCache.set(cwd, pending);
  }
  return pending;
}

/** `provider/modelId` or `provider/modelId:level` → the selector's value (the level stays in the text). */
export function parseModelValue(value: string): { provider: string; modelId: string; level?: string } | null {
  const match = /^([^/\s]+)\/(.+?)(?::(off|minimal|low|medium|high|xhigh|max))?$/.exec(value.trim());
  return match ? { provider: match[1], modelId: match[2], ...(match[3] ? { level: match[3] } : {}) } : null;
}

export function ModelField({ id, value, placeholder, readOnly, cwd, onChange }: { id: string; value: string; placeholder?: string; readOnly?: boolean; cwd?: string; onChange: (value: string) => void }) {
  const { t } = useI18n();
  const contextCwd = useContext(OptionsCwdContext);
  const folder = cwd || contextCwd || "";
  const [options, setOptions] = useState<ModelSelectorOption[]>([]);
  useEffect(() => {
    let live = true;
    void loadModelOptions(folder).then((next) => live && setOptions(next));
    return () => {
      live = false;
    };
  }, [folder]);
  const parsed = parseModelValue(value);
  const known = parsed ? options.find((option) => option.provider === parsed.provider && option.modelId === parsed.modelId) : undefined;
  return (
    <div className="wf-picker-field" id={id}>
      <ModelSelector
        variant="field"
        placement="auto"
        options={options}
        value={parsed ? { provider: parsed.provider, modelId: parsed.modelId } : null}
        {...(parsed && !known ? { selectedLabel: value } : {})}
        emptyLabel={placeholder || t("workflows.picker.model")}
        ariaLabel={t("workflows.picker.model")}
        disabled={readOnly === true}
        onChange={(provider, modelId) => onChange(`${provider}/${modelId}${parsed?.level ? `:${parsed.level}` : ""}`)}
        {...(value && !readOnly ? { onClear: () => onChange("") } : {})}
      />
    </div>
  );
}

export function FolderField({ id, value, placeholder, readOnly, suggestions, onChange }: { id: string; value: string; placeholder?: string; readOnly?: boolean; suggestions: string[]; onChange: (value: string) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const listId = suggestions.length ? `${id}-list` : undefined;
  return (
    <div className="wf-row wf-picker-field">
      <input id={id} className="wf-input" value={value} placeholder={placeholder} readOnly={readOnly} list={listId} autoComplete="off" onChange={(event) => onChange(event.target.value)} />
      {listId && (
        <datalist id={listId}>
          {suggestions.map((entry) => <option key={entry} value={entry} />)}
        </datalist>
      )}
      {!readOnly && (
        <button type="button" className="wf-icon-btn" aria-label={t("workflows.picker.browse")} title={t("workflows.picker.browse")} onClick={() => setOpen(true)}>
          <WfIcon name="folder" size={16} />
        </button>
      )}
      {open && (
        <DirectoryPicker
          {...(value ? { initialPath: value } : {})}
          onCancel={() => setOpen(false)}
          onSelect={(path) => {
            setOpen(false);
            onChange(path);
          }}
        />
      )}
    </div>
  );
}
