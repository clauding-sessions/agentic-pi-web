// What the draft carries besides its text: quoted sessions as chips and attached images as
// thumbnails, each removed with its ×.
import { ImagePreview } from "@/components/ImagePreview";
import { useI18n } from "@/hooks/useI18n";
import type { AttachedImage } from "@/lib/chat-input/attachments";
import { formatShortRelativeTime } from "@/lib/i18n/format";
import { referenceTitle, type SessionReferenceTarget } from "@/lib/chat-input/session-reference-target";

function RemoveIcon() {
  return (
    <svg width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <line x1="1" y1="1" x2="7" y2="7" /><line x1="7" y1="1" x2="1" y2="7" />
    </svg>
  );
}

/** Quoted sessions: chips beside the attachments, removed with the × */
export function SessionReferenceChips({ references, onRemove }: { references: SessionReferenceTarget[]; onRemove: (id: string) => void }) {
  const { t, locale } = useI18n();
  if (references.length === 0) return null;
  // A chip's tooltip: the project folder and when the session last changed,
  // the two facts a title alone does not tell.
  const referenceTooltip = (reference: SessionReferenceTarget) => {
    const project = reference.cwd ? reference.cwd.split(/[\\/]/).pop() ?? "" : "";
    const updated = reference.modified
      ? formatShortRelativeTime(reference.modified, locale, new Date())
      : "";
    return [project, updated].filter(Boolean).join(" · ") || referenceTitle(reference);
  };
  return (
    <div style={{ display: "flex", gap: 6, marginBottom: 6, flexWrap: "wrap" }}>
      {references.map((reference) => (
        <span
          key={reference.id}
          title={referenceTooltip(reference)}
          style={{
            display: "flex", alignItems: "center", gap: 4,
            maxWidth: 260, padding: "3px 4px 3px 7px",
            border: "1px solid rgba(59,130,246,0.28)", borderRadius: 6,
            background: "color-mix(in srgb, var(--accent) 8%, var(--bg-panel))",
            color: "var(--text)", fontSize: 12,
          }}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: "var(--accent)" }} aria-hidden="true">
            <path d="M8 8h8M8 12h8M8 16h5" /><rect x="4" y="4" width="16" height="16" rx="2" />
          </svg>
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {referenceTitle(reference)}
          </span>
          <button
            type="button"
            onClick={() => onRemove(reference.id)}
            aria-label={t("chat.removeReference")}
            title={t("chat.removeReference")}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 16, height: 16, flexShrink: 0, padding: 0,
              border: "none", borderRadius: 4, background: "none",
              color: "var(--text-dim)", cursor: "pointer",
            }}
          >
            <RemoveIcon />
          </button>
        </span>
      ))}
    </div>
  );
}

export function ImageAttachments({ images, onRemove }: { images: AttachedImage[]; onRemove: (index: number) => void }) {
  if (images.length === 0) return null;
  return (
    <div style={{ display: "flex", gap: 6, marginBottom: 6, flexWrap: "wrap" }}>
      {images.map((img, i) => (
        <div key={i} style={{ position: "relative", flexShrink: 0 }}>
          <ImagePreview key={img.previewUrl} src={img.previewUrl}>
            <img
              src={img.previewUrl}
              alt=""
              style={{ width: 56, height: 56, objectFit: "cover", borderRadius: 6, border: "1px solid var(--border)", display: "block" }}
            />
          </ImagePreview>
          <button
            type="button"
            onClick={() => onRemove(i)}
            style={{
              position: "absolute", top: -4, right: -4,
              width: 16, height: 16, borderRadius: "50%",
              background: "var(--bg-panel)", border: "1px solid var(--border)",
              display: "flex", alignItems: "center", justifyContent: "center",
              cursor: "pointer", padding: 0, color: "var(--text-muted)",
            }}
          >
            <RemoveIcon />
          </button>
        </div>
      ))}
    </div>
  );
}
