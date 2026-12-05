// A worktree removal's questions in the project and worktree picker: the body in place of the list (a phone's sheet,
// or a failure), and a desktop's row for a checkout with changes.

import { useId } from "react";
import { useI18n } from "@/hooks/useI18n";

/**
 * A removal's body: the question for a checkout with changes, else what went
 * wrong. Focus starts on a Cancel, so Enter does not discard the checkout's
 * changes: this one on a desktop, the sheet's own on a phone (`focusCancel`).
 */
export function WorktreeRemoveForm({
  heading,
  dirty,
  busy,
  error,
  showCancel,
  onForce,
  onCancel,
}: {
  heading: string | null;
  dirty: boolean;
  busy: boolean;
  error: string | null;
  showCancel: boolean;
  onForce: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="sidebar-worktree-form">
      {heading && <div className="sidebar-menu-header">{heading}</div>}
      {dirty && <div className="sidebar-worktree-message">{t("sidebar.forceRemoveCheckout")}</div>}
      {(dirty || showCancel) && (
        <div className="sidebar-worktree-form-buttons">
          {dirty && (
            <button type="button" className="sidebar-worktree-force" disabled={busy} onClick={onForce}>
              {t("sidebar.force")}
            </button>
          )}
          {showCancel && (
            <button type="button" className="sidebar-worktree-cancel" data-sidebar-menu-autofocus="" onClick={onCancel}>
              {t("sidebar.cancel")}
            </button>
          )}
        </div>
      )}
      {error && <div className="sidebar-worktree-error" role="alert">{error}</div>}
    </div>
  );
}

/**
 * A classic worktree menu's question for a checkout with changes, in that
 * checkout's row as on main. Its buttons are the menu's items (arrow keys
 * reach them); Cancel takes focus, so Enter does not discard the changes,
 * and goes back to the list.
 */
export function WorktreeConfirmRow({ busy, onForce, onCancel }: { busy: boolean; onForce: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const questionId = useId();
  return (
    <div className="sidebar-worktree-confirm">
      <span id={questionId} className="sidebar-worktree-confirm-text" title={t("sidebar.forceRemoveCheckout")}>
        {t("sidebar.forceRemoveCheckout")}
      </span>
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        data-sidebar-menu-item=""
        aria-describedby={questionId}
        aria-disabled={busy ? true : undefined}
        className="sidebar-worktree-force"
        onClick={() => { if (!busy) onForce(); }}
      >
        {t("sidebar.force")}
      </button>
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        data-sidebar-menu-item=""
        data-sidebar-menu-autofocus=""
        className="sidebar-worktree-cancel"
        onClick={onCancel}
      >
        {t("sidebar.cancel")}
      </button>
    </div>
  );
}
