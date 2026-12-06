// A remote PC's budget per calendar month for the orchestrator's models
// (T11.1/6): empty for none. Saved when the field is left or Enter is pressed;
// once the month's cost reaches it, the orchestrator refuses the PC's model
// requests, and the card says so.
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { budgetReached, parseBudget, type RemoteDevice } from "@/lib/settings/remote";

export function RemoteBudget({ device, busy, onBudget }: { device: RemoteDevice; busy: boolean; onBudget: (budget: number | null) => void }) {
  const { t } = useI18n();
  const saved = device.budget === null ? "" : String(device.budget);
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  const parsed = parseBudget(text);
  const save = () => {
    if (parsed !== undefined && parsed !== device.budget) onBudget(parsed);
  };
  return (
    <>
      <dt>{t("remote.budget")}</dt>
      <dd>
        <span className="remote-budget">
          $
          <input
            className="remote-select"
            inputMode="decimal"
            aria-label={t("remote.budget")}
            aria-invalid={parsed === undefined}
            placeholder={t("remote.budgetNone")}
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => e.key === "Enter" && save()}
          />
        </span>
        {budgetReached(device) && <div className="remote-budget-reached" role="status">{t("remote.budgetReached")}</div>}
      </dd>
    </>
  );
}
