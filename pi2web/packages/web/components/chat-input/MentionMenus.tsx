// The @ and # menus above the composer: the project's files matching an @token, and the
// sessions matching a #token.
import { FolderIcon, getFileIcon } from "@/components/FileIcons";
import type { FileMention } from "@/hooks/chat-input/useFileMention";
import type { SessionMention } from "@/hooks/chat-input/useSessionMention";
import { useI18n } from "@/hooks/useI18n";
import { formatShortRelativeTime } from "@/lib/i18n/format";
import { menuMaxHeight, paletteHeaderStyle, paletteShellStyle } from "./MenuStyle";

export function FileMentionMenu({ mention }: { mention: FileMention }) {
  const { t } = useI18n();
  const { matches, loading } = mention;
  const matchCountLabel = matches.length === 1 ? t("chat.match") : t("chat.matches", { count: matches.length });
  // With a truncated index, local results are provisional — the
  // debounced server search over the full listing replaces them.
  const truncatedHint = mention.truncated && !mention.serverResultInUse
    ? (mention.query?.query ? t("chat.searchingAll") : t("chat.indexTruncated"))
    : "";
  return (
    <div ref={mention.menuRef} style={paletteShellStyle(menuMaxHeight("48vh, 400px", mention.maxHeight))}>
      <div style={paletteHeaderStyle()}>
        <span>
          {loading
            ? t("chat.loadingFiles")
            : t("chat.files", { label: matchCountLabel, hint: truncatedHint })}
        </span>
        <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
      </div>
      <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 4 }}>
        {!loading && matches.length === 0 ? (
          <div style={{ padding: "6px 8px", fontSize: 12, color: "var(--text-dim)" }}>
            {mention.needsServerSearch && !mention.serverResultInUse ? t("chat.searching") : t("chat.noMatchingFiles")}
          </div>
        ) : (
          matches.map((entry, index) => {
            const active = index === mention.activeIndex;
            const name = entry.path.split("/").pop() ?? entry.path;
            const dirPrefix = entry.path.slice(0, entry.path.length - name.length);
            return (
              <button
                key={`${entry.isDir ? "d" : "f"}:${entry.path}`}
                ref={(node) => {
                  mention.itemRefs.current[index] = node;
                }}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  mention.apply(entry);
                }}
                onMouseEnter={() => mention.setActiveIndex(index)}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "6px 8px",
                  border: "none",
                  borderRadius: 6,
                  background: active ? "var(--bg-selected)" : "none",
                  color: "var(--text)",
                  cursor: "pointer",
                  textAlign: "left",
                  fontSize: 12.5,
                  fontFamily: "var(--font-mono)",
                }}
              >
                <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
                  {entry.isDir ? <FolderIcon size={14} /> : getFileIcon(name, 14)}
                </span>
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {dirPrefix && <span style={{ color: "var(--text-dim)" }}>{dirPrefix}</span>}
                  {name}
                  {entry.isDir && <span style={{ color: "var(--text-dim)" }}>/</span>}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

export function SessionMentionMenu({ mention }: { mention: SessionMention }) {
  const { t, locale } = useI18n();
  const { matches, loading } = mention;
  const matchCountLabel = matches.length === 1 ? t("chat.match") : t("chat.matches", { count: matches.length });
  return (
    <div ref={mention.menuRef} style={paletteShellStyle(menuMaxHeight("48vh, 400px", mention.maxHeight))}>
      <div style={paletteHeaderStyle()}>
        <span>
          {loading
            ? t("chat.loadingSessions")
            : t("chat.sessions", { label: matchCountLabel })}
        </span>
        <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
      </div>
      <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 4 }}>
        {!loading && matches.length === 0 ? (
          <div style={{ padding: "6px 8px", fontSize: 12, color: "var(--text-dim)" }}>
            {t("chat.noMatchingSessions")}
          </div>
        ) : (
          matches.map((session, index) => {
            const active = index === mention.activeIndex;
            const title = session.name || session.firstMessage || session.id;
            const cwdBase = session.cwd.split(/[\\/]/).pop() || session.cwd;
            return (
              <button
                key={session.id}
                ref={(node) => {
                  mention.itemRefs.current[index] = node;
                }}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  void mention.apply(session);
                }}
                onMouseEnter={() => mention.setActiveIndex(index)}
                style={{
                  width: "100%",
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                  padding: "6px 8px",
                  border: "none",
                  borderRadius: 6,
                  background: active ? "var(--bg-selected)" : "none",
                  color: "var(--text)",
                  cursor: "pointer",
                  textAlign: "left",
                  fontSize: 12.5,
                }}
              >
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {title}
                </span>
                <span style={{
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontSize: 11,
                  color: "var(--text-dim)",
                  fontFamily: "var(--font-mono)",
                }}>
                  {cwdBase} · {formatShortRelativeTime(session.modified, locale)}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
