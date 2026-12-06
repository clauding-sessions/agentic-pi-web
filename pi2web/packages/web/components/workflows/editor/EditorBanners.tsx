// [agentic-fork] The lines under the editor's header: another process runs the workflows (passive),
// an active workflow that failed to come back up, nodes whose public link stays empty because the
// public listener is off (T9.4/7), and the editor's own banner, which for a
// change made elsewhere offers Reload and Keep mine.
import type { WorkflowEditorController } from "@/hooks/workflows/useWorkflowEditor";
import { useI18n } from "@/hooks/useI18n";
import { WfIcon } from "../icons";

const TONE = { error: "error", info: "info", conflict: "warning", external: "warning" } as const;

export function EditorBanners({ editor }: { editor: WorkflowEditorController }) {
  const { t } = useI18n();
  const { banner, setBanner } = editor;
  const { manager, activation, unreachableNodes, reloadFromServer, keepMine } = editor.persistence;
  return (
    <>
      {manager?.status === "passive" && (
        <div className="wf-banner wf-banner-warning" role="status">{t("workflows.manager.passive", { pid: manager.lockOwnerPid ?? "?" })}</div>
      )}
      {activation.active && activation.error && !banner && (
        <div className="wf-banner wf-banner-error" role="alert">{t("workflows.active.reactivateFailed", { message: activation.error })}</div>
      )}
      {unreachableNodes.length > 0 && (
        <div className="wf-banner wf-banner-warning" role="status">{t("workflows.editor.noPublicAddress", { nodes: unreachableNodes.join(", ") })}</div>
      )}
      {banner && (
        <div className={`wf-banner wf-banner-${TONE[banner.kind]}`} role={banner.kind === "error" ? "alert" : "status"}>
          <span>{banner.text}</span>
          <span className="wf-spacer" />
          {(banner.kind === "conflict" || banner.kind === "external") && (
            <>
              <button type="button" className="wf-btn wf-btn-sm" onClick={() => void reloadFromServer()}>{t("workflows.editor.reload")}</button>
              <button type="button" className="wf-btn wf-btn-sm wf-btn-ghost" onClick={() => void keepMine(banner.versionId)}>{t("workflows.editor.keepMine")}</button>
            </>
          )}
          <button type="button" className="wf-icon-btn" aria-label={t("workflows.close")} onClick={() => setBanner(null)}><WfIcon name="x" size={14} /></button>
        </div>
      )}
    </>
  );
}
