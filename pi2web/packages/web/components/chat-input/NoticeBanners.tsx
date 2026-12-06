// The notices above the composer about where a message would go: a missing session folder, a
// model error, `enabledModels` patterns that matched nothing, and images the model cannot take.
import { useEffect, useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { modelSupportsImageInput } from "@/lib/chat-input/attachments";
import type { ComposerModel } from "@/lib/chat-input/controls";

function ModelNoticeBanner({ tone, title, body, onClose, children }: { tone: "error" | "warning"; title: string; body: string; onClose?: () => void; children?: ReactNode }) {
  const { t } = useI18n();
  const color = tone === "error" ? "239,68,68" : "234,179,8";
  return (
    <div
      role="alert"
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        maxHeight: 120,
        marginBottom: 8,
        padding: "7px 10px",
        overflowY: "auto",
        border: `1px solid rgba(${color},0.3)`,
        borderRadius: 6,
        background: `rgba(${color},0.07)`,
        color: `rgb(${color})`,
        fontSize: 11,
        lineHeight: 1.45,
      }}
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
        style={{ flexShrink: 0, marginTop: 1 }}
        aria-hidden="true"
      >
        <path d="M10.3 2.9 1.8 17a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 2.9a2 2 0 0 0-3.4 0Z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontWeight: 600 }}>{title}</div>
        <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{body}</div>
        {children}
      </div>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label={t("sidebar.dismiss")}
          style={{
            flexShrink: 0,
            background: "none",
            border: "none",
            padding: "0 2px",
            cursor: "pointer",
            color: "inherit",
            opacity: 0.7,
            fontSize: 13,
            lineHeight: 1,
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}

/**
 * The session's folder no longer exists: nothing was sent, and no model was asked (#1422).
 * `onFork` offers pi's Fork (pi 1.5.2): the session copied into a folder that exists.
 */
export function MissingCwdBanner({ cwd, onFork }: { cwd?: string | null; onFork?: () => void }) {
  const { t } = useI18n();
  if (!cwd) return null;
  return (
    <ModelNoticeBanner tone="error" title={t("chat.cwdMissingTitle")} body={t("chat.cwdMissingBody", { cwd })}>
      {onFork && (
        <button
          type="button"
          onClick={onFork}
          style={{
            display: "block",
            marginTop: 6,
            padding: "2px 8px",
            border: "1px solid currentColor",
            borderRadius: 5,
            background: "transparent",
            color: "inherit",
            cursor: "pointer",
            font: "inherit",
          }}
        >
          {t("chat.cwdMissingFork")}
        </button>
      )}
    </ModelNoticeBanner>
  );
}

export function ModelErrorBanner({ error }: { error?: string | null }) {
  const { t } = useI18n();
  if (!error) return null;
  return <ModelNoticeBanner tone="error" title={t("chat.modelError")} body={error} />;
}

/** Surfaces `enabledModels` patterns that matched nothing, so a typo is visible (#307). */
export function ModelScopeWarningBanner({ warnings }: { warnings?: string[] }) {
  const { t } = useI18n();
  if (!warnings || warnings.length === 0) return null;
  return (
    <ModelNoticeBanner
      tone="warning"
      title={warnings.length > 1 ? t("chat.modelScopeWarnings") : t("chat.modelScopeWarning")}
      body={warnings.join("\n")}
    />
  );
}

/**
 * Warns when images are attached but the selected model is known not to accept
 * image input (#584), including a resolved default. Unknown models stay silent.
 * Dismissed, it stays away until the images are gone.
 */
export function ImageSupportWarning({ imageCount, model, modelList }: {
  imageCount: number;
  model?: { provider: string; modelId: string } | null;
  modelList?: ComposerModel[];
}) {
  const { t } = useI18n();
  const [imageWarningDismissed, setImageWarningDismissed] = useState(false);
  useEffect(() => {
    if (imageCount === 0) setImageWarningDismissed(false);
  }, [imageCount]);

  if (imageCount === 0 || modelSupportsImageInput(model, modelList) || imageWarningDismissed) return null;
  const entry = modelList?.find((m) => m.provider === model?.provider && m.id === model?.modelId);
  return (
    <ModelNoticeBanner
      tone="warning"
      title={t("chat.imageNotSupportedTitle")}
      body={t("chat.imageNotSupportedBody", { model: entry?.name || model?.modelId || "" })}
      onClose={() => setImageWarningDismissed(true)}
    />
  );
}
