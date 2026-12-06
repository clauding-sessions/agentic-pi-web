import { useEffect, useRef } from "react";
import { useProjectTrustListing } from "@/hooks/useProjectTrustListing";
import { useI18n } from "@/hooks/useI18n";
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { revealHiddenCharacters } from "@/lib/mcp-settings/mcp-server-display";
import { openStackedDialog } from "@/lib/layout/stacked-dialog";
import { type ProjectTrustFailure, type ProjectTrustMcpListing, settledTrustNotice } from "@/lib/sessions/project-trust-listing";
import { ProjectTrustMcpSection, STATUS_ID } from "./project-trust/ProjectTrustMcpSection";

const NOTICE_ID = "project-trust-notice";

/**
 * Asks before trusting a project, and lists what its `.pi/mcp.json` would
 * connect once trusted (ADR 0006: the visibility that replaced per-entry
 * approval). The listing is fetched when the dialog opens, not taken from the
 * status the page loaded with: the file can change in between. Trust waits for
 * it, so the list cannot appear under a click already on its way, but a
 * listing that fails or takes too long stops holding Trust back. The same
 * answer carries the folder's trust as it is now, which goes to `onStatus`;
 * a folder trusted meanwhile, or no longer needing trust, is no longer offered
 * Trust. It opens from the page's restricted-mode banner and from Settings ›
 * MCP's trust notice, above Settings, so Escape closes it alone.
 */
export function ProjectTrustDialog({
  cwd,
  busy,
  error,
  onCancel,
  onConfirm,
  onStatus,
}: {
  cwd: string;
  busy: boolean;
  error: ProjectTrustFailure | null;
  onCancel: () => void;
  onConfirm: () => void;
  /** The fresh status the dialog read, so the page's restricted-mode banner can follow it. */
  onStatus?: (status: ProjectTrustStatus) => void;
}) {
  const listing = useProjectTrustListing(cwd, onStatus);

  return (
    <ProjectTrustDialogView
      cwd={cwd}
      busy={busy}
      error={error}
      listing={listing}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

/** The dialog for a listing in any state, without the fetch; exported for tests. */
export function ProjectTrustDialogView({
  cwd,
  busy,
  error,
  listing,
  onCancel,
  onConfirm,
}: {
  cwd: string;
  busy: boolean;
  error: ProjectTrustFailure | null;
  listing: ProjectTrustMcpListing;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  const loading = listing.state === "loading";
  const notice = listing.state === "loaded" ? settledTrustNotice(listing.status) : undefined;
  const dialogRef = useRef<HTMLDivElement>(null);
  // Read through refs, so the Escape listener registered once sees the current props.
  const busyRef = useRef(busy);
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    busyRef.current = busy;
    onCancelRef.current = onCancel;
  }, [busy, onCancel]);

  // The dialog can open above Settings › MCP: Escape closes it alone (taken in
  // the capture phase, before Settings' own handler), focus moves into it, and
  // goes back to what had it once it closes. Escape is ignored while trusting,
  // like Cancel and the backdrop, but still never reaches Settings.
  useEffect(() => openStackedDialog(document, dialogRef.current, () => {
    if (!busyRef.current) onCancelRef.current();
  }), []);

  return (
    <div
      role="presentation"
      className="project-trust-backdrop"
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-trust-title"
        aria-describedby="project-trust-description"
        tabIndex={-1}
        className="project-trust-dialog"
      >
        <div className="project-trust-body">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="project-trust-icon"
          >
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
            <path d="m9 12 2 2 4-4" />
          </svg>
          <div className="project-trust-content">
            <div id="project-trust-title" className="project-trust-title">
              {t("trust.dialogTitle")}
            </div>
            <div id="project-trust-description" className="project-trust-text">
              {t("trust.dialogBody")}
            </div>
            <code className="project-trust-path">{revealHiddenCharacters(cwd)}</code>
            {notice && <p id={NOTICE_ID} role="status" className="project-trust-notice">{t(notice)}</p>}
            {listing.state === "loaded" && listing.statusError !== undefined && (
              <div className="project-trust-mcp-failed">
                <p className="project-trust-mcp-line is-warning">{t("mcp.reason.trust-unreadable")}</p>
                <code className="project-trust-mcp-detail">{revealHiddenCharacters(listing.statusError)}</code>
              </div>
            )}
            <ProjectTrustMcpSection listing={listing} />
          </div>
        </div>
        {/* Outside the scrolling body, so a long server list cannot hide it. */}
        {error && <ProjectTrustError error={error} />}
        <div className="project-trust-footer">
          <button
            type="button"
            className="project-trust-button"
            onClick={onCancel}
            disabled={busy}
          >
            {notice ? t("trust.close") : t("trust.cancel")}
          </button>
          {!notice && (
            <button
              type="button"
              className="project-trust-button is-primary"
              onClick={onConfirm}
              disabled={busy || loading}
              aria-busy={busy || undefined}
              aria-describedby={loading ? STATUS_ID : undefined}
            >
              {busy ? t("trust.trusting") : t("trust.trustProject")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Why trusting failed: the translated reason, or for an internal or network failure its diagnostic. */
function ProjectTrustError({ error }: { error: ProjectTrustFailure }) {
  const { t } = useI18n();
  const translated = error.reason !== undefined && error.reason !== "internal";
  return (
    <div role="alert" className="project-trust-error">
      {translated ? t(`mcp.reason.${error.reason}`) : t("trust.trustFailed")}
      {!translated && <code className="project-trust-error-detail">{revealHiddenCharacters(error.error)}</code>}
    </div>
  );
}
