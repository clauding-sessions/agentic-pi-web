import { useI18n } from "@/hooks/useI18n";

// The project's resources are not loaded until it is trusted: a cell of the top bar on a desktop,
// a banner under it on a phone. Opens the trust dialog.
export function ProjectTrustWarning({ mobileBanner, onOpen }: { mobileBanner: boolean; onOpen: () => void }) {
  const { t: translate } = useI18n();
  return (
    <button
      type="button"
      onClick={onOpen}
      title={translate("trust.resourcesNotLoaded")}
      aria-label={translate("trust.resourcesNotLoaded")}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: mobileBanner ? "flex-start" : "center",
        gap: 6,
        width: mobileBanner ? "100%" : undefined,
        minHeight: mobileBanner ? 32 : undefined,
        height: mobileBanner ? undefined : "100%",
        padding: mobileBanner ? "6px 12px" : "0 12px",
        background: mobileBanner ? "color-mix(in srgb, #d97706 8%, var(--bg-panel))" : "none",
        border: "none",
        borderRight: mobileBanner ? "none" : "1px solid var(--border)",
        borderBottom: mobileBanner ? "1px solid var(--border)" : "none",
        color: "var(--warning)",
        cursor: "pointer",
        flexShrink: 0,
        fontSize: 11,
        lineHeight: 1.35,
        textAlign: "left",
      }}
      data-mobile-trust-banner={mobileBanner ? "true" : undefined}
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
        <path d="M12 8v4" />
        <path d="M12 16h.01" />
      </svg>
      <span>{translate("trust.resourcesNotLoaded")}</span>
    </button>
  );
}
