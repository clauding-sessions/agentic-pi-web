import { useCopyFeedback } from "@/hooks/useCopyFeedback";
import { useI18n } from "@/hooks/useI18n";
import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import { COPY_TITLE_KEY, sessionInfoSections, type CopyableRow, type SessionCopyField, type StatRow } from "@/lib/sessions/session-info";
import type { SessionInfo } from "@/lib/types";

// The session panel under the stats button: the session's file and id, its project, message and
// token counts. Pops in with a light wash (app/app-shell.css).
export function SessionInfoPanel({ sessionStats, session, contextUsage, isMobile }: {
  sessionStats: SessionStatsInfo | null;
  session: SessionInfo | null;
  contextUsage: ContextUsage | null;
  isMobile: boolean;
}) {
  const { locale, t: translate } = useI18n();
  const sections = sessionStats ? sessionInfoSections(sessionStats, session, contextUsage, translate, locale) : null;
  return (
    <div className="session-info-popover" style={{
      background: "var(--bg-panel)",
      borderBottom: "1px solid var(--border)",
      boxShadow: "0 10px 28px rgba(0,0,0,0.10)",
      padding: "12px 16px",
    }}>
      {sections ? (
        <div style={{
          display: "grid",
          gridTemplateColumns: isMobile
            ? "1fr"
            : "minmax(360px, 1.7fr) minmax(140px, 0.55fr) minmax(190px, 0.75fr)",
          gap: isMobile ? 16 : 24,
          fontSize: 12,
          lineHeight: 1.5,
          fontFamily: "var(--font-mono)",
        }}>
          <div style={{ display: "flex", flexDirection: "column", gap: isMobile ? 16 : 20 }}>
            <CopyableSection title={translate("session.infoSection")} keyPrefix="session-info" rows={sections.sessionRows} />
            {sections.projectRows.length > 0 && <CopyableSection title={translate("session.projectSection")} keyPrefix="project-info" rows={sections.projectRows} />}
          </div>
          <StatSection title={translate("session.messages")} rows={sections.messageRows} />
          <StatSection title={translate("session.tokens")} rows={sections.tokenRows} valueAlign="right" compact />
        </div>
      ) : (
        <div style={{ fontSize: 12, color: "var(--text-muted)", fontStyle: "italic" }}>
          {translate("session.load")}
        </div>
      )}
    </div>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>{children}</div>;
}

function StatSection({ title, rows, valueAlign = "left", compact = false }: {
  title: string;
  rows: StatRow[];
  valueAlign?: "left" | "right";
  compact?: boolean;
}) {
  return (
    <div style={{ minWidth: 0 }}>
      <SectionTitle>{title}</SectionTitle>
      <div style={{
        display: "grid",
        gridTemplateColumns: compact ? "max-content max-content" : "auto minmax(0, 1fr)",
        columnGap: compact ? 14 : 12,
        rowGap: 4,
        justifyContent: compact ? "start" : undefined,
      }}>
        {rows.map(([label, value]) => (
          <div key={`${title}:${label}`} style={{ display: "contents" }}>
            <div style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{label}</div>
            <div style={{
              color: "var(--text-muted)",
              minWidth: 0,
              overflowWrap: compact ? "normal" : "anywhere",
              textAlign: valueAlign,
              whiteSpace: valueAlign === "right" ? "nowrap" : "normal",
            }}>{value}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function CopyableSection({ title, keyPrefix, rows }: { title: string; keyPrefix: string; rows: CopyableRow[] }) {
  return (
    <div style={{ minWidth: 0 }}>
      <SectionTitle>{title}</SectionTitle>
      <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) auto", columnGap: 12, rowGap: 8, alignItems: "start" }}>
        {rows.map((row) => (
          <div key={`${keyPrefix}:${row.label}`} style={{ display: "contents" }}>
            <div style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{row.label}</div>
            <div style={{
              color: "var(--text-muted)",
              minWidth: 0,
              overflowWrap: "anywhere",
              wordBreak: "break-word",
              whiteSpace: "normal",
            }}>{row.value}</div>
            <div>{row.copyField ? <CopyButton field={row.copyField} value={row.value} /> : null}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function CopyButton({ field, value }: { field: SessionCopyField; value: string }) {
  const { t: translate } = useI18n();
  const { copied, copy } = useCopyFeedback();
  return (
    <button
      type="button"
      title={copied ? translate("session.copied") : translate(COPY_TITLE_KEY[field])}
      onClick={() => copy(value)}
      style={{
        alignSelf: "start",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 22,
        height: 22,
        marginTop: -2,
        color: copied ? "var(--accent)" : "var(--text-dim)",
        background: "transparent",
        border: "1px solid var(--border)",
        borderRadius: 4,
        cursor: "pointer",
        flex: "0 0 auto",
        transition: "color 0.12s, border-color 0.12s, background 0.12s",
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.color = "var(--accent)";
        e.currentTarget.style.borderColor = "var(--accent)";
        e.currentTarget.style.background = "var(--bg-hover)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.color = copied ? "var(--accent)" : "var(--text-dim)";
        e.currentTarget.style.borderColor = "var(--border)";
        e.currentTarget.style.background = "transparent";
      }}
    >
      {copied ? (
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ) : (
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )}
    </button>
  );
}
