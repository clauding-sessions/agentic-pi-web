// Naming an entry in place: a rename, or a new folder's row at the top of its parent's entries.
// Enter or leaving the field keeps the name, Escape drops it.
import { useContext, useEffect, useRef } from "react";
import { FileManageContext } from "@/hooks/file-explorer/useFileManage";
import { FolderIcon } from "../FileIcons";

export function InlineNameInput({ initial, isDir, onSubmit, onCancel }: {
  initial: string;
  isDir: boolean;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    // The name without its extension, as Finder and VS Code select it.
    const dot = isDir ? -1 : initial.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial, isDir]);
  const finish = (submit: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    const name = inputRef.current?.value.trim() ?? "";
    if (submit && name && name !== initial) onSubmit(name);
    else onCancel();
  };
  return (
    <input
      ref={inputRef}
      defaultValue={initial}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") { event.preventDefault(); finish(true); }
        if (event.key === "Escape") { event.preventDefault(); finish(false); }
      }}
      onBlur={() => finish(true)}
      spellCheck={false}
      className="file-tree-rename"
    />
  );
}

/** The row a new folder is named in, at the top of its parent's entries. */
export function NewFolderRow({ directory, depth }: { directory: string; depth: number }) {
  const manage = useContext(FileManageContext);
  if (!manage || manage.creatingIn !== directory) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, paddingLeft: 8 + depth * 14, paddingRight: 8, height: "var(--row-height-compact)" }}>
      <span style={{ width: 10, flexShrink: 0 }} />
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}><FolderIcon size={14} open={false} /></span>
      <InlineNameInput initial="" isDir onSubmit={(name) => manage.submitCreateFolder(directory, name)} onCancel={manage.cancelEdit} />
    </div>
  );
}
