import { useMemo, useState, type ReactNode } from "react";
import { splitSessionReferences } from "@pi2web/shared/session-reference-block";
import { parseSkillExpansion, skillExpansionToCommand } from "@pi2web/shared/slash-display";
import { EXPANDABLE_TITLE_STYLE, ExpandableBlock } from "@/components/ExpandableBlock";
import { MarkdownBody } from "@/components/MarkdownBody";
import { SessionReferenceBlock } from "@/components/SessionReferenceBlock";
import { useCopyFeedback } from "@/hooks/useCopyFeedback";
import { useI18n } from "@/hooks/useI18n";
import type { FileLinkTarget } from "@/lib/markdown/file-links";
import { formatTime, getMessageImages, replaceUserMessageText, userMessageText } from "@/lib/transcript/message-view";
import type { UserMessage } from "@/lib/types";
import { ImageThumbnails } from "./ImageThumbnails";
import { CancelIcon, CopyMessageButton, EditFromHereIcon, ForkIcon, MessageActionButton } from "./MessageActionButton";
import { SafeMarkdownBody } from "./SafeMarkdownBody";

// Cap the user's text so an abnormally long message does not push the
// conversation off screen (#419); overflow scrolls inside that text. The cap
// sits on each piece of text, not the bubble: a quoted session and an expanded
// skill cap themselves, and one scroll area inside another left two scrollbars.
const USER_TEXT_MAX_HEIGHT = 300;

export function UserMessageView({ message, cwd, onOpenFile, entryId, onFork, forkEntryId, forking, onEditContent, onCancelEdit, isEditing }: {
  message: UserMessage;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  entryId?: string;
  onFork?: (entryId: string, message: UserMessage) => void;
  forkEntryId?: string;
  forking?: boolean;
  onEditContent?: (message: UserMessage, entryId: string) => void;
  onCancelEdit?: () => void;
  isEditing?: boolean;
}) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const { copied, copy } = useCopyFeedback();

  const content = userMessageText(message);
  // An invoked skill shows as its own collapsed block, as pi's TUI shows it;
  // the arguments after it are the user's own text.
  const skill = useMemo(() => parseSkillExpansion(content), [content]);
  // Copy and edit take it back as the command the user typed.
  const commandText = skill ? skillExpansionToCommand(content) : null;
  // A message that quoted other sessions carries their transcripts as
  // `<session-reference>` blocks (lib/session-reference.ts): each shows as one
  // collapsed line, so the conversation around it stays readable (#1716).
  const text = skill ? skill.args : content;
  const segments = useMemo(() => splitSessionReferences(text), [text]);
  const images = getMessageImages(message.content);

  const time = formatTime(message.timestamp);
  const editTarget = commandText ? replaceUserMessageText(message, commandText) : message;
  const forkFromHere = forkEntryId && onFork ? () => onFork(forkEntryId, editTarget) : undefined;
  const editFromHere = entryId && onEditContent ? () => onEditContent(editTarget, entryId) : undefined;
  const canCancelEdit = !!isEditing && !!onCancelEdit;
  const branchActionsShown = hovered || !!forking || canCancelEdit;

  return (
    <div
      className="pw-user-msg"
      style={{ marginBottom: 16, display: "flex", flexDirection: "column", alignItems: "flex-end" }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div style={{ display: "flex", alignItems: "flex-end", gap: 6, maxWidth: "85%" }}>
        <div
          className="pw-user-bubble"
          data-editing={isEditing ? "" : undefined}
          style={{
            flex: 1,
            minWidth: 0,
            background: isEditing ? "color-mix(in srgb, var(--accent) 14%, var(--user-bg))" : "var(--user-bg)",
            border: isEditing ? "1px solid color-mix(in srgb, var(--accent) 62%, var(--user-bg))" : "1px solid rgba(59,130,246,0.2)",
            boxShadow: isEditing ? "0 0 0 2px color-mix(in srgb, var(--accent) 16%, transparent)" : undefined,
            borderRadius: 12,
            padding: "8px 12px",
            fontSize: "calc(14px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.6,
            color: "var(--text)",
            wordBreak: "break-word",
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
            {images.length > 0 && <ImageThumbnails images={images} border="1px solid rgba(59,130,246,0.15)" />}
            {skill && (
              <ExpandableBlock
                label={t("chat.skillBlock")}
                title={<span style={{ ...EXPANDABLE_TITLE_STYLE, color: "var(--text)" }}>{skill.name}</span>}
              >
                <MarkdownBody className="markdown-user-message" keepLineBreaks cwd={cwd} onOpenFile={onOpenFile}>{skill.content}</MarkdownBody>
              </ExpandableBlock>
            )}
            {segments.map((segment, index) => (
              segment.kind === "reference"
                ? <SessionReferenceBlock key={`reference-${index}`} reference={segment} />
                : <SafeMarkdownBody key={`text-${index}`} className="markdown-user-message" maxHeight={USER_TEXT_MAX_HEIGHT} keepLineBreaks cwd={cwd} onOpenFile={onOpenFile}>{segment.text}</SafeMarkdownBody>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom row: action buttons + timestamp */}
      <div className="pw-msg-actions" style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, marginTop: 3 }}>
        <ActionGroup shown={hovered}>
          <CopyMessageButton copied={copied} onCopy={() => copy(commandText ?? content)} />
        </ActionGroup>
        {(forkFromHere || editFromHere || canCancelEdit) && (
          <ActionGroup shown={branchActionsShown}>
            {editFromHere && !canCancelEdit && (
              <MessageActionButton icon={<EditFromHereIcon />} label={t("i18n.editFromHere")} title={t("i18n.editFromHereTitle")} onClick={editFromHere} />
            )}
            {canCancelEdit && (
              <MessageActionButton icon={<CancelIcon />} label={t("i18n.cancel")} title={t("i18n.cancel")} ariaLabel={t("i18n.cancel")} onClick={onCancelEdit} highlighted strong />
            )}
            {forkFromHere && (
              <MessageActionButton
                icon={<ForkIcon />}
                label={forking ? t("i18n.creating") : t("i18n.newSession")}
                title={forking ? t("i18n.creatingSession") : t("i18n.newSessionTitle")}
                onClick={forkFromHere}
                highlighted={forking}
                disabled={forking}
              />
            )}
          </ActionGroup>
        )}
        {time && <span style={{ fontSize: 10, color: "var(--text-dim)" }}>{time}</span>}
      </div>
    </div>
  );
}

/** Buttons that show while the message is hovered (or something keeps them, as an edit does). */
function ActionGroup({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <div style={{ display: "flex", gap: 3, opacity: shown ? 1 : 0, pointerEvents: shown ? "auto" : "none", transition: "opacity 0.12s" }}>
      {children}
    </div>
  );
}
