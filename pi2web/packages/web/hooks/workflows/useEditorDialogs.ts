// [agentic-fork] What the editor has open over its canvas: the Node Creator, a node's details (NDV,
// or read-only during a preview), the context menu, the rename dialog and the shortcut help.
import { useCallback, useMemo, useState } from "react";
import type { EditorMenu } from "@/lib/workflows/client/editor-ui";
import type { CreatorRequest } from "@/lib/workflows/client/node-placement";

export function useEditorDialogs() {
  const [creator, setCreator] = useState<CreatorRequest | null>(null);
  const [ndv, setNdv] = useState<string | null>(null);
  const [previewNdv, setPreviewNdv] = useState<string | null>(null);
  const [menu, setMenu] = useState<EditorMenu | null>(null);
  const [rename, setRename] = useState<string | null>(null);
  const [help, setHelp] = useState(false);

  /** Esc closes the menu, else the Node Creator, else the help; false when none was open. */
  const closeTopmost = useCallback(() => {
    if (menu) setMenu(null);
    else if (creator) setCreator(null);
    else if (help) setHelp(false);
    else return false;
    return true;
  }, [menu, creator, help]);

  return useMemo(() => ({
    creator, setCreator, ndv, setNdv, previewNdv, setPreviewNdv, menu, setMenu, rename, setRename, help, setHelp, closeTopmost,
  }), [creator, ndv, previewNdv, menu, rename, help, closeTopmost]);
}

export type EditorDialogs = ReturnType<typeof useEditorDialogs>;
