// A row's menu, the session rows' menu with a file's actions: what is done to the entry first
// (Mention, Download, Show in Finder), then where it is and what it is called (Rename, New
// folder), Delete last in red. Delete asks first, in the menu; Shift skips the question.
import { useMemo } from "react";
import type { FileManage } from "@/hooks/file-explorer/useFileManage";
import { useI18n } from "@/hooks/useI18n";
import { fileUrl } from "@/lib/api/files";
import { getRelativeFilePath } from "@/lib/files/file-paths";
import { DownloadIcon, FolderOpenIcon, FolderPlusIcon, MentionIcon, PencilIcon, TrashIcon } from "../SidebarIcons";
import { SidebarMenu, SidebarMenuQuestion } from "../SidebarMenu";
import type { SidebarMenuItem } from "../SidebarMenuSurface";

interface Props {
  manage: FileManage;
  cwd: string;
  mobile: boolean;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  /** "Show in Finder" (Explorer, file manager); `reveal` resolves a failure's message, or null. */
  fileManager?: { label: string; reveal: (path: string) => Promise<string | null> };
  notify: (toast: { message: string }) => void;
}

export function FileRowMenu({ manage, cwd, mobile, onAtMention, fileManager, notify }: Props) {
  const { t } = useI18n();
  const { menu, closeMenu, askDelete, deleteNode, startRename, startCreateFolder } = manage;

  const items = useMemo<SidebarMenuItem[] | undefined>(() => {
    if (!menu) return undefined;
    const { node } = menu;
    const list: SidebarMenuItem[] = [];
    if (onAtMention) {
      list.push({ type: "item", id: "mention", label: t("files.insertPath"), icon: <MentionIcon size={14} />, onSelect: () => onAtMention(getRelativeFilePath(node.fullPath, cwd), node.isDir) });
    }
    if (!node.isDir) {
      list.push({
        type: "item",
        id: "download",
        label: t("files.downloadItem"),
        icon: <DownloadIcon />,
        onSelect: () => {
          const link = document.createElement("a");
          link.href = fileUrl(node.fullPath, "download");
          link.download = node.name;
          link.click();
        },
      });
    }
    if (fileManager) {
      list.push({
        type: "item",
        id: "reveal",
        label: fileManager.label,
        icon: <FolderOpenIcon />,
        onSelect: () => {
          void fileManager.reveal(node.fullPath).then((failure) => {
            if (failure) notify({ message: failure });
          });
        },
      });
    }
    if (list.length > 0) list.push({ type: "separator", id: "separator-edit" });
    list.push({ type: "item", id: "rename", label: t("files.rename"), icon: <PencilIcon />, shortcut: "R", onSelect: () => startRename(node.fullPath) });
    if (node.isDir) {
      list.push({ type: "item", id: "new-folder", label: t("files.newFolder"), icon: <FolderPlusIcon />, shortcut: "N", onSelect: () => startCreateFolder(node.fullPath) });
    }
    list.push({ type: "separator", id: "separator-delete" });
    list.push({
      type: "item",
      id: "delete",
      label: `${t("files.delete")}…`,
      icon: <TrashIcon />,
      shortcut: "D",
      danger: true,
      onSelect: ({ shiftKey, keepOpen }) => {
        if (shiftKey) {
          deleteNode(node);
          return;
        }
        keepOpen();
        askDelete(true);
      },
    });
    return list;
  }, [askDelete, cwd, deleteNode, fileManager, menu, notify, onAtMention, startCreateFolder, startRename, t]);

  return (
    <SidebarMenu
      open={menu !== null}
      anchor={menu?.anchor ?? null}
      sheet={mobile}
      ariaLabel={t("sidebar.fileActions")}
      title={menu?.node.name}
      items={menu?.askDelete ? undefined : items}
      cancelLabel={t("sidebar.cancel")}
      focusCancel={Boolean(menu?.askDelete)}
      focusKey={menu?.askDelete ? "ask-delete" : "items"}
      onClose={closeMenu}
      returnFocusTo={menu?.opener ?? null}
    >
      {menu?.askDelete && (
        <SidebarMenuQuestion
          heading={t("files.deleteHeading", { name: menu.node.name })}
          headingTitle={menu.node.fullPath}
          notes={[t(menu.node.isDir ? "files.deleteFolderNote" : "files.deleteNote")]}
          confirmLabel={t("files.delete")}
          cancelLabel={t("sidebar.cancel")}
          sheet={mobile}
          onConfirm={() => {
            const { node } = menu;
            closeMenu();
            deleteNode(node);
          }}
          onCancel={() => askDelete(false)}
        />
      )}
    </SidebarMenu>
  );
}
