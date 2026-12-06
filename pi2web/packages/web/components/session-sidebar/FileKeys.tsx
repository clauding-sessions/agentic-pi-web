import type { FileKeys as FileKeysState } from "@/hooks/session-sidebar/useFileKeys";
import { useI18n } from "@/hooks/useI18n";
import { ChangesIcon, CheckIcon, EyeIcon, FolderPlusIcon, RefreshIcon, UploadIcon } from "@/components/SidebarIcons";
import { ToolbarIconButton } from "./ToolbarIconButton";

interface Props {
  keys: FileKeysState;
  explorerCwd: string | null;
  stacked: boolean;
  uploadMenuOpen: boolean;
  onToggleUploadMenu: (opener: HTMLElement) => void;
  /** The ignored-files switch's class: in the files tab it starts the tree's two views. */
  ignoredFilesClassName?: string;
}

/**
 * The files' keys: below the sessions in the files section's header row,
 * in the files tab in the row under the picker. Always the same ones in
 * the same places; without a folder they wait, disabled. Their icons are
 * 13px in the header row (smaller keys there, beside the label), 14px in the
 * files tab's row.
 */
export function FileKeys({ keys, explorerCwd, stacked, uploadMenuOpen, onToggleUploadMenu, ignoredFilesClassName }: Props) {
  const { t } = useI18n();
  const keyIconSize = stacked ? 13 : 14;
  return (
    <>
      <ToolbarIconButton
        ref={keys.uploadButtonRef}
        onClick={() => {
          const opener = keys.uploadButtonRef.current;
          if (!opener) return;
          onToggleUploadMenu(opener);
        }}
        disabled={!explorerCwd || keys.uploadBusy}
        menu
        expanded={uploadMenuOpen}
        title={t("sidebar.uploadFilesTitle")}
      >
        <UploadIcon size={keyIconSize} />
      </ToolbarIconButton>
      <ToolbarIconButton
        onClick={keys.createFolder}
        disabled={!explorerCwd}
        title={t("files.newFolder")}
      >
        <FolderPlusIcon size={keyIconSize} />
      </ToolbarIconButton>
      <ToolbarIconButton
        onClick={keys.refresh}
        disabled={!explorerCwd}
        title={t("sidebar.refreshExplorer")}
        done={keys.refreshDone}
      >
        {keys.refreshDone ? <CheckIcon size={keyIconSize} /> : <RefreshIcon size={keyIconSize} />}
      </ToolbarIconButton>
      <ToolbarIconButton
        onClick={keys.toggleIgnoredFiles}
        disabled={!explorerCwd}
        title={t("sidebar.showIgnoredFiles")}
        pressed={keys.showIgnoredFiles}
        className={ignoredFilesClassName}
      >
        <EyeIcon size={keyIconSize} />
      </ToolbarIconButton>
      {/* The tree's second view, its changes: there without changes too,
          disabled, so nothing moves as an agent edits files and commits. */}
      <ToolbarIconButton
        ref={keys.changesKeyRef}
        onClick={keys.toggleChanges}
        disabled={keys.changesKeyDisabled}
        title={t("sidebar.changedFiles", { count: keys.changesCount })}
        pressed={!keys.changesKeyDisabled && !keys.changesCollapsed}
      >
        <ChangesIcon size={keyIconSize} />
      </ToolbarIconButton>
    </>
  );
}
