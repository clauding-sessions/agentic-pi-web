// The command menus above the composer: the `/` palette, its commands grouped by source in a
// grid, and the completions an extension offers for its command's argument.
import type { ArgumentCompletion } from "@/hooks/chat-input/useArgumentCompletion";
import type { SlashPalette } from "@/hooks/chat-input/useSlashPalette";
import { useI18n } from "@/hooks/useI18n";
import { getSlashDescription, isDormantSkillCommand, SLASH_SOURCE_GROUP_LABEL_KEYS } from "@/lib/chat-input/slash-commands";
import { menuMaxHeight, paletteCardStyle, paletteHeaderStyle, paletteShellStyle } from "./MenuStyle";

export function ArgumentCompletionMenu({ completion, slashCountLabel }: { completion: ArgumentCompletion; slashCountLabel: string }) {
  const { t } = useI18n();
  const { items, index: activeIndex } = completion;
  return (
    <div ref={completion.menuRef} role="listbox" aria-label={t("chat.slashCommands", { label: slashCountLabel })} style={{ ...paletteShellStyle(menuMaxHeight("48vh, 360px", completion.maxHeight)), zIndex: 121 }}>
      <div style={paletteHeaderStyle()}>
        <span>{t("chat.slashCommands", { label: items.length === 1 ? t("chat.match") : t("chat.matches", { count: items.length }) })}</span>
        <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
      </div>
      <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
        {items.map((item, index) => (
          <button key={`${item.value}:${index}`} ref={(node) => { completion.itemRefs.current[index] = node; }} type="button" role="option" aria-selected={index === activeIndex}
            onMouseDown={(event) => { event.preventDefault(); completion.apply(item); }}
            onMouseEnter={() => completion.setIndex(index)}
            style={paletteCardStyle(index === activeIndex)}>
            <span style={{ fontSize: 13, overflowWrap: "anywhere", wordBreak: "break-word" }}>{item.label}</span>
            {item.description && <span style={{ color: "var(--text-dim)", fontSize: 11, lineHeight: 1.35 }}>{item.description}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SlashCommandMenu({ slash, loading }: { slash: SlashPalette; loading?: boolean }) {
  const { t } = useI18n();
  return (
    <div
      ref={slash.menuRef}
      style={paletteShellStyle(menuMaxHeight("72.8vh, 598px", slash.maxHeight))}
    >
      <div style={paletteHeaderStyle()}>
        <span>{loading ? t("chat.loadingCommands") : t("chat.slashCommands", { label: slash.countLabel })}</span>
        <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
      </div>
      <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 10 }}>
        {!loading && slash.matchCount === 0 ? (
          <div style={{ padding: "2px 2px 4px", fontSize: 12, color: "var(--text-dim)" }}>
            {t("chat.noCommands")}
          </div>
        ) : (
          slash.groups.map((group) => (
            <section key={group.source} style={{ marginBottom: 12 }}>
              <div
                style={{
                  position: "sticky",
                  top: -10,
                  zIndex: 1,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "4px 0 6px",
                  background: "var(--bg)",
                  color: "var(--text-dim)",
                  fontSize: 10,
                  fontWeight: 600,
                  textTransform: "uppercase",
                }}
              >
                <span>{t(SLASH_SOURCE_GROUP_LABEL_KEYS[group.source])}</span>
                <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500 }}>{group.items.length}</span>
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                  gap: 8,
                }}
              >
                {group.items.map(({ command, index }) => {
                  const active = index === slash.activeIndex;
                  const dormant = isDormantSkillCommand(command, slash.skillDormancy);
                  return (
                    <button
                      key={`${command.source}:${command.name}`}
                      ref={(node) => {
                        slash.itemRefs.current[index] = node;
                      }}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        slash.apply(command);
                      }}
                      onMouseEnter={() => slash.setActiveIndex(index)}
                      style={{
                        width: "100%",
                        minWidth: 0,
                        minHeight: 58,
                        ...paletteCardStyle(active),
                      }}
                    >
                      <span style={{
                        fontSize: 13,
                        fontFamily: "var(--font-mono)",
                        overflowWrap: "anywhere",
                        wordBreak: "break-word",
                        color: dormant ? "var(--text-dim)" : undefined,
                      }}>
                        /{command.name}
                        {dormant && (
                          <span style={{
                            marginLeft: 6,
                            padding: "0 4px",
                            border: "1px solid var(--border)",
                            borderRadius: 3,
                            fontSize: 9,
                            color: "var(--text-dim)",
                            whiteSpace: "nowrap",
                          }}>
                            {t("chat.dormant")}
                          </span>
                        )}
                      </span>
                      {command.description && (
                        <span style={{
                          display: "-webkit-box",
                          WebkitBoxOrient: "vertical",
                          WebkitLineClamp: 2,
                          overflow: "hidden",
                          fontSize: 11,
                          lineHeight: 1.35,
                          color: "var(--text-dim)",
                        }}>
                          {getSlashDescription(command, t)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
