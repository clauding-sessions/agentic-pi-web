// Settings › General › Chat: how thinking shows, quoting a selection, which key
// sends, and pi's queue modes for messages sent while the agent works.
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { setEnterSendMode, useEnterSendMode } from "@/hooks/useEnterSendMode";
import { readQueueModes, setQueueMode, type QueueMode, type QueueModes } from "@/lib/api/general-settings";
import { errorMessage } from "@/lib/errors";
import { isThinkingExpandedByDefault, setThinkingExpandedByDefault } from "@/lib/transcript/thinking-expansion-preference";
import { ConfigSwitch } from "../settings-ui/ConfigControls";
import { ChoiceRow } from "./ChoiceRow";

const QUEUE_MODE_SETTINGS = [
  ["steeringMode", "settings.steeringMode"],
  ["followUpMode", "settings.followUpMode"],
] as const;
const QUEUE_MODES = [
  ["one-at-a-time", "settings.queueModeOneAtATime"],
  ["all", "settings.queueModeAll"],
] as const;

export function ChatSection({ quoteSelectionEnabled, onQuoteSelectionChange }: {
  quoteSelectionEnabled: boolean;
  onQuoteSelectionChange: (enabled: boolean) => void;
}) {
  const { t } = useI18n();
  const enterSendMode = useEnterSendMode();
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const [queueModes, setQueueModes] = useState<QueueModes | null>(null);
  const [queueModesSaving, setQueueModesSaving] = useState(false);
  const [queueModesError, setQueueModesError] = useState<string | null>(null);

  useEffect(() => {
    setThinkingExpanded(isThinkingExpandedByDefault());
  }, []);

  useEffect(() => {
    let cancelled = false;
    void readQueueModes()
      .then((data) => {
        if (!cancelled) setQueueModes(data);
      })
      .catch((cause) => {
        if (!cancelled) setQueueModesError(errorMessage(cause));
      });
    return () => { cancelled = true; };
  }, []);

  // pi's steeringMode (#1771) and followUpMode; the server applies them to the open sessions too.
  const chooseQueueMode = async (key: keyof QueueModes, mode: QueueMode) => {
    setQueueModesSaving(true);
    setQueueModesError(null);
    try {
      setQueueModes(await setQueueMode(key, mode));
    } catch (cause) {
      setQueueModesError(errorMessage(cause));
    } finally {
      setQueueModesSaving(false);
    }
  };

  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("settings.chat")}</h3>
      <div className="settings-chat-options">
        <div className="settings-chat-option settings-chat-switch-option">
          <span>{t("settings.thinkingExpandedDefault")}</span>
          <ConfigSwitch
            checked={thinkingExpanded}
            label={t("settings.thinkingExpandedDefault")}
            onChange={(enabled) => {
              setThinkingExpandedByDefault(enabled);
              setThinkingExpanded(enabled);
            }}
          />
        </div>
        <div className="settings-chat-option settings-chat-switch-option">
          <span>{t("settings.quoteSelection")}</span>
          <ConfigSwitch checked={quoteSelectionEnabled} label={t("settings.quoteSelection")} onChange={onQuoteSelectionChange} />
        </div>
        <ChoiceRow
          label={t("settings.enterSendMode")}
          name="enter-send-mode"
          value={enterSendMode}
          options={[
            { value: "enter", label: t("settings.enterSendModeEnter") },
            { value: "ctrlEnter", label: t("settings.enterSendModeCtrlEnter") },
          ]}
          onChange={setEnterSendMode}
        />
        {QUEUE_MODE_SETTINGS.map(([key, heading]) => (
          <ChoiceRow
            key={key}
            label={t(heading)}
            name={key}
            value={queueModes?.[key] ?? null}
            options={QUEUE_MODES.map(([mode, label]) => ({ value: mode, label: t(label) }))}
            disabled={queueModes === null || queueModesSaving}
            onChange={(mode) => void chooseQueueMode(key, mode)}
          />
        ))}
      </div>
      {queueModesError && <p role="alert" className="settings-general-error">{queueModesError}</p>}
    </section>
  );
}
