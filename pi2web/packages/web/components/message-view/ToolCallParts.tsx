import type { CSSProperties } from "react";
import { ImagePreview } from "@/components/ImagePreview";
import { TRANSCRIPT_NOTICE_WARNING_COLOR } from "@/components/TranscriptNotices";
import { useI18n } from "@/hooks/useI18n";
import { RemoteImageLink } from "@/components/RemoteImageLink";
import { remoteImage } from "@/lib/markdown/links";
import { imageSource } from "@/lib/transcript/message-view";
import type { ResultDiff } from "@/lib/tools/tool-call-card";
import type { ToolField } from "@/lib/tools/tool-fields";
import type { ImageContent } from "@/lib/types";
import { SplitPatchView } from "./PatchDiff";

const TOOL_FIELD_LABEL: CSSProperties = {
  padding: "4px 12px 4px 0",
  color: "var(--text-dim)",
  fontSize: "calc(11px + var(--chat-font-size-offset, 0px))",
  whiteSpace: "nowrap",
  verticalAlign: "top",
};

const TOOL_FIELD_VALUE: CSSProperties = {
  padding: "4px 0",
  color: "var(--text-muted)",
  fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
  fontFamily: "var(--font-mono)",
  overflowWrap: "anywhere",
};

// A value with newlines of its own keeps them, scrolled in place.
const TOOL_FIELD_BLOCK: CSSProperties = {
  margin: 0,
  padding: "8px 10px",
  maxHeight: 260,
  overflow: "auto",
  border: "1px solid var(--border)",
  borderRadius: 6,
  background: "var(--bg)",
  font: "inherit",
  lineHeight: 1.5,
  whiteSpace: "pre-wrap",
};

const inputBorder = (isError: boolean) => (isError ? "1px solid rgba(248,113,113,0.25)" : "1px solid rgba(34,197,94,0.2)");
const resultBorder = (isError: boolean) => `1px solid ${isError ? "rgba(248,113,113,0.3)" : "rgba(34,197,94,0.15)"}`;

/** An open card's input: its arguments as rows when they are flat, else as text. */
export function ToolInput({ fields, text, isError }: { fields: ToolField[] | null; text: string; isError: boolean }) {
  if (fields) {
    return (
      <div style={{ padding: "6px 10px 8px", background: "var(--bg-subtle)", borderTop: inputBorder(isError) }}>
        <table style={{ borderCollapse: "collapse" }}>
          <tbody>
            {fields.map((field) => (
              <tr key={field.key}>
                <td style={TOOL_FIELD_LABEL}>{field.key}</td>
                <td style={TOOL_FIELD_VALUE}>
                  {field.multiline ? <pre style={TOOL_FIELD_BLOCK}>{field.value}</pre> : field.value}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <pre
      style={{
        margin: 0,
        padding: "8px 10px",
        color: "var(--text-muted)",
        fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
        lineHeight: 1.5,
        overflow: "auto",
        background: "var(--bg-subtle)",
        borderTop: inputBorder(isError),
        whiteSpace: "pre-wrap",
        wordBreak: "break-all",
      }}
    >
      {text}
    </pre>
  );
}

/** A result's images, large enough to read, each opening its preview. */
export function ResultImages({ images, isError }: { images: ImageContent[]; isError: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        gap: 8,
        flexWrap: "wrap",
        padding: "10px",
        background: "var(--bg)",
        borderTop: resultBorder(isError),
      }}
    >
      {images.map((image, index) => {
        const src = imageSource(image);
        if (!src) return null;
        const remote = remoteImage(src);
        if (remote) return <RemoteImageLink key={`${src}-${index}`} image={remote} />;
        return (
          <ImagePreview
            key={`${src}-${index}`}
            src={src}
            style={{ maxWidth: "100%" }}
          >
            <img
              src={src}
              alt=""
              loading="lazy"
              style={{
                display: "block",
                maxWidth: "min(100%, 720px)",
                maxHeight: 520,
                borderRadius: 6,
                objectFit: "contain",
                border: "1px solid var(--border)",
              }}
            />
          </ImagePreview>
        );
      })}
    </div>
  );
}

/** A read whose image the model could not see: it got a placeholder in its place. */
export function ImageUnsupportedNotice({ model }: { model: string }) {
  const { t } = useI18n();
  return (
    <div
      data-image-unsupported-notice
      style={{
        padding: "6px 10px",
        color: TRANSCRIPT_NOTICE_WARNING_COLOR,
        fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
        lineHeight: 1.5,
        background: "var(--bg)",
        borderTop: "1px solid rgba(34,197,94,0.15)",
      }}
    >
      {t("chat.readImageUnsupported", { model })}
    </div>
  );
}

export function PairedDiffResult({ diff }: { diff: ResultDiff }) {
  return (
    <div style={{ borderTop: "1px solid rgba(34,197,94,0.15)", background: "var(--bg)" }}>
      <SplitPatchView text={diff.text} />
    </div>
  );
}

/** A result's text, or "No output" in its place. */
export function PairedResult({ text, isEmpty, isError }: {
  text: string;
  isEmpty: boolean;
  isError: boolean;
}) {
  const { t } = useI18n();
  return (
    <div
      style={{
        borderTop: resultBorder(isError),
        background: isError ? "rgba(248,113,113,0.04)" : "var(--bg-subtle)",
      }}
    >
      <pre
        style={{
          margin: 0,
          padding: "8px 10px",
          color: isError ? "var(--danger)" : (isEmpty ? "var(--text-dim)" : "var(--text-muted)"),
          fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
          lineHeight: 1.5,
          overflow: "auto",
          maxHeight: 400,
          background: "var(--bg)",
          whiteSpace: "pre-wrap",
          wordBreak: "break-all",
          fontStyle: isEmpty ? "italic" : "normal",
          opacity: isEmpty ? 0.6 : 1,
        }}
      >
        {isEmpty ? t("i18n.noOutput") : text}
      </pre>
    </div>
  );
}
