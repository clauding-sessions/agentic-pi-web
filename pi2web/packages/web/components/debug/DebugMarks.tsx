// The debug panel's small marks (components/DebugPanel.tsx): glyphs, badges, the browser and system icons,
// dots, chips, bars and sparklines, the status ring, the verdict line and the issue list.

import type { ReactNode } from "react";
import { SpinnerIcon } from "@/components/SidebarIcons";
import { formatDebugDuration } from "@/lib/debug/format";
import {
  DEBUG_SAMPLE_COUNT,
  type DebugSample,
  type DebugStatusState,
  type DebugTone,
  sparkHeight,
  sparkStats,
} from "@/lib/debug/display";
import type { DebugIssue, DebugVerdict } from "@/lib/debug/issues";
import type { Translate } from "@/lib/i18n/types";

type GlyphKind = "server" | "warning" | "error";

/** One 24-grid stroke glyph in `currentColor`; decorative, the text beside it says what it is. */
export function Glyph({ kind, size = 12 }: { kind: GlyphKind; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === "server" && (
        <>
          <rect x="3" y="3" width="18" height="8" rx="2" />
          <rect x="3" y="13" width="18" height="8" rx="2" />
          <path d="M7 7h.01M7 17h.01" />
        </>
      )}
      {kind === "warning" && (
        <>
          <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </>
      )}
      {kind === "error" && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M15 9l-6 6M9 9l6 6" />
        </>
      )}
    </svg>
  );
}

export interface BadgeItem {
  tone: DebugTone;
  /** This page's own: filled. */
  filled?: boolean;
  /** A stream still starting: a dashed outline. */
  dashed?: boolean;
  /** Lapsed, inactive or exited: drawn faint. */
  faded?: boolean;
  title: string;
  /** The badge's own word when it is not the run's: a liveness provider's name. */
  text?: string;
}

/** A badge's classes: the tone sets its color; filled, dashed and faint say whose it is and how it stands. */
export function badgeClass(item: Pick<BadgeItem, "tone" | "filled" | "dashed" | "faded">, extra?: string): string {
  return ["debug-badge", extra, `is-${item.tone}`, item.filled && "is-filled", item.dashed && "is-dashed", item.faded && "is-faded"]
    .filter(Boolean)
    .join(" ");
}

/**
 * One boxed word per item ("SSE", a provider's name), each with its own tooltip, up to
 * `cap`, then "+n". The run is an image named `label`; `plain` drops the role when an enclosing
 * group already names it. No items, nothing.
 */
export function BadgeRun({ text, items, cap, label, plain = false }: {
  text: string;
  items: readonly BadgeItem[];
  cap: number;
  label: string;
  plain?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <span className="debug-run" title={label} {...(plain ? {} : { role: "img", "aria-label": label })}>
      {items.slice(0, cap).map((item, index) => (
        <span key={index} className={badgeClass(item, item.text !== undefined ? "is-name" : undefined)} title={item.title}>
          {item.text ?? text}
        </span>
      ))}
      {items.length > cap && <span className="debug-run-more">{`+${items.length - cap}`}</span>}
    </span>
  );
}

// Small marks for a page's browser and system, 24-grid strokes in currentColor like Glyph, drawn
// to be told apart at 12px; the title says the words. The systems are filled shapes (Simple
// Icons, CC0), which read at that size where outlines blur.
const CLIENT_GLYPHS: Record<string, ReactNode> = {
  Chrome: (
    <>
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="12" r="4" />
      <path d="M21.17 8H12M3.95 6.06 8.54 14M10.88 21.94 15.46 14" />
    </>
  ),
  Safari: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88z" />
    </>
  ),
  Firefox: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 17a3.5 3.5 0 0 0 3.5-3.5c0-2.5-2-3.5-2.5-6-1.5 1.5-1 3-2 3.5-.5-.5-1-1-1-2-1.5 1-1.5 2.5-1.5 4.5A3.5 3.5 0 0 0 12 17z" />
    </>
  ),
  Edge: (
    <>
      <path d="M21 12a9 9 0 1 0-4.5 7.8" />
      <path d="M7 13.5c0-3 2.5-5 5.5-5 2.5 0 4.5 1.5 4.5 3.5 0 1.3-1 2-2.5 2H10" />
    </>
  ),
  Opera: (
    <>
      <circle cx="12" cy="12" r="10" />
      <ellipse cx="12" cy="12" rx="4" ry="7" />
    </>
  ),
  macOS: <AppleMark />,
  iOS: <AppleMark />,
  Windows: <path fill="currentColor" stroke="none" d="M0 0h11.377v11.372H0zm12.623 0H24v11.372H12.623zM0 12.623h11.377V24H0zm12.623 0H24V24H12.623z" />,
  Android: <path d="M4.5 18a7.5 7.5 0 0 1 15 0zM8 12 6.5 9.5M16 12l1.5-2.5M9.5 15h.01M14.5 15h.01" />,
  Linux: <path d="m4 17 6-5-6-5M12 19h8" />,
  ChromeOS: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M2 20h20" />
    </>
  ),
};

function AppleMark() {
  return (
    <path
      fill="currentColor"
      stroke="none"
      d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"
    />
  );
}

/** The browser's and the system's marks, in that order; nothing for a label it does not know. */
export function ClientIcons({ client }: { client: string | null | undefined }) {
  const parts = client ? client.split(" · ").filter((part) => part in CLIENT_GLYPHS) : [];
  if (parts.length === 0) return null;
  return (
    <span className="debug-client" aria-hidden="true">
      {parts.map((part) => (
        <svg
          key={part}
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {CLIENT_GLYPHS[part]}
        </svg>
      ))}
    </span>
  );
}

export function Dot({ tone, ring = false }: { tone: DebugTone; ring?: boolean }) {
  return <span className={`debug-dot is-${tone}${ring ? " is-ring" : ""}`} aria-hidden="true" />;
}

export function Chip({ tone, children, title }: { tone: DebugTone; children: ReactNode; title?: string }) {
  return <span className={`debug-chip is-${tone}`} title={title}>{children}</span>;
}

/** A value against its scale; hidden from screen readers, whose text is the label and value beside it. */
export function Bar({ fraction, tone, width, height = 4, notches, title, className }: {
  fraction: number;
  tone: DebugTone;
  width: number | string;
  height?: number;
  notches?: readonly number[];
  title?: string;
  className?: string;
}) {
  return (
    <span className={`debug-bar is-${tone}${className ? ` ${className}` : ""}`} style={{ width, height }} title={title} aria-hidden="true">
      <span className="debug-bar-fill" style={{ width: `${fraction * 100}%` }} />
      {notches?.map((notch) => <span key={notch} className="debug-bar-notch" style={{ left: `${notch * 100}%` }} />)}
    </span>
  );
}

// One width for the panel's bars and sparklines: a wide panel keeps a value next to its bar.
export const BAR_WIDTH = 120;

/**
 * Round trips, newest on the right; the 5 s timeout is full height, a failure is a full bar. The
 * bars stand on a full-width baseline one pixel below them, so a few short answers read as a
 * chart, not as a dashed line.
 */
export function Sparkline({ samples, label }: { samples: readonly DebugSample[]; label: string }) {
  const shown = samples.slice(-DEBUG_SAMPLE_COUNT);
  return (
    <span className="debug-spark" role="img" aria-label={label} title={label}>
      <svg width="120" height="15" viewBox="0 0 120 15" aria-hidden="true">
        <rect x="0" y="14" width="120" height="1" style={{ fill: "var(--border)" }} />
        {shown.map((sample, index) => {
          const height = sample.failed ? 14 : Math.max(1, Math.round(sparkHeight(sample.ms) * 14));
          return (
            <rect
              key={index}
              className={`is-${sample.tone}`}
              x={120 - (shown.length - index) * 4 + 1}
              y={14 - height}
              width="3"
              height={height}
              fill="currentColor"
            />
          );
        })}
      </svg>
    </span>
  );
}

/** The sidebar's status slot: spinner, awaiting dot, or a ring by state. */
export function StatusSlot({ state, label }: { state: DebugStatusState; label: string }) {
  if (state === "awaiting") {
    return (
      <span className="debug-status">
        <span className="session-tree-awaiting" role="img" aria-label={label} title={label} />
      </span>
    );
  }
  if (state === "running") {
    return (
      <span className="debug-status is-accent" title={label}>
        <SpinnerIcon size={12} label={label} />
      </span>
    );
  }
  return (
    <span className="debug-status" role="img" aria-label={label} title={label}>
      <span className={`debug-status-ring is-${state}`} />
    </span>
  );
}

export function VerdictView({ verdict, t }: { verdict: DebugVerdict; t: Translate }) {
  const text = {
    reading: () => t("debug.reading"),
    hidden: () => t("debug.poll.hidden"),
    issues: () => t("debug.health.issues", { count: verdict.count }),
    waiting: () => t("debug.poll.waiting"),
    ok: () => t("debug.health.ok"),
  }[verdict.kind]();
  return (
    <span className={`debug-panel-status is-${verdict.kind === "ok" ? "muted" : verdict.tone}`}>
      {verdict.kind === "issues" && <Glyph kind={verdict.tone === "error" ? "error" : "warning"} />}
      {verdict.kind === "ok" && <Dot tone="ok" />}
      {(verdict.kind === "hidden" || verdict.kind === "waiting") && <Dot tone="dim" ring />}
      <span className="debug-panel-status-text">{text}</span>
    </span>
  );
}

/** One line per fault: its tone's mark, then the sentence, which names what it is about. */
export function IssueList({ issues }: { issues: readonly DebugIssue[] }) {
  return (
    <ul className="debug-issues">
      {issues.map((issue, index) => (
        <li key={`${issue.id}:${index}`} className={`debug-issue is-${issue.tone}`}>
          <Glyph kind={issue.tone} />
          <span className="debug-issue-text">{issue.text}</span>
        </li>
      ))}
    </ul>
  );
}

export function sparkLabel(samples: readonly DebugSample[], t: Translate): string {
  const stats = sparkStats(samples);
  if (stats.count === 0) return t("debug.notYet");
  return t("debug.spark.title", { count: stats.count, median: formatDebugDuration(stats.median, t), max: formatDebugDuration(stats.max, t) });
}

export function SampleValue({ samples, t }: { samples: readonly DebugSample[]; t: Translate }) {
  const last = samples[samples.length - 1];
  if (!last) return <span className="debug-value is-dim">—</span>;
  return <span className={`debug-value is-${last.tone}`}>{last.failed ? "—" : formatDebugDuration(last.ms, t)}</span>;
}
