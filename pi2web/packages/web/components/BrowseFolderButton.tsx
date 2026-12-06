// A "Browse…" button that opens the folder picker (DirectoryPicker) and hands
// back the folder chosen; Settings › Sandbox and a session's own sandbox
// folders use it next to a typed path (T8.1/10).
import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { DirectoryPicker } from "./DirectoryPicker";
import { ConfigButton } from "./settings-ui/ConfigControls";

interface Props {
  /** Where the picker starts: the typed path, when it is one. */
  initialPath?: string;
  onPick: (path: string) => void;
  disabled?: boolean;
}

export function BrowseFolderButton({ initialPath, onPick, disabled = false }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const start = initialPath?.startsWith("/") ? initialPath : undefined;
  return (
    <>
      <ConfigButton size="small" variant="ghost" disabled={disabled} onClick={() => setOpen(true)}>{t("sandbox.browse")}</ConfigButton>
      {open && (
        <DirectoryPicker
          {...(start ? { initialPath: start } : {})}
          onCancel={() => setOpen(false)}
          onSelect={(path) => {
            setOpen(false);
            onPick(path);
          }}
        />
      )}
    </>
  );
}
