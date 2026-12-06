// What takes a row's place while it is edited: a name field (a session's
// title, a project's display name) and a delete confirmation.
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { isImeKey } from "@/lib/browser/ime";
import { TrashIcon } from "../SidebarIcons";

/** Enter or blur saves the raw text; Escape cancels. */
export function RenameInput({
  initialValue,
  label,
  maxLength,
  onCommit,
  onCancel,
}: {
  initialValue: string;
  label: string;
  maxLength?: number;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  // Enter or Escape ends the rename; the blur that follows when the input
  // goes away must not commit a second time (or after a cancel).
  const doneRef = useRef(false);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  const commit = (text: string) => {
    if (doneRef.current) return;
    doneRef.current = true;
    onCommit(text);
  };

  return (
    <input
      ref={inputRef}
      className="session-tree-rename"
      value={value}
      aria-label={label}
      maxLength={maxLength}
      onChange={(event) => setValue(event.target.value)}
      onBlur={(event) => commit(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (isImeKey(event)) return;
        if (event.key === "Enter") {
          event.preventDefault();
          commit(event.currentTarget.value);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (doneRef.current) return;
          doneRef.current = true;
          onCancel();
        }
      }}
    />
  );
}

/** A row's delete confirmation; also a side chat's in the Agents switcher (AgentSessionPanel). */
export function DeleteConfirm({
  label,
  deleteLabel,
  cancelLabel,
  onConfirm,
  onCancel,
}: {
  label: string;
  deleteLabel: string;
  cancelLabel: string;
  onConfirm: (event: ReactMouseEvent) => void;
  onCancel: (event: ReactMouseEvent) => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  // Opened from a menu, focus has nowhere to be (the menu and the row's ⋯ are
  // gone): put it on the safe choice so the keyboard can answer.
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body) cancelRef.current?.focus();
  }, []);

  return (
    <>
      <span className="session-tree-confirm-text">{label}</span>
      <button type="button" className="session-tree-confirm-delete" onClick={onConfirm}>
        <TrashIcon size={12} />
        {deleteLabel}
      </button>
      <button ref={cancelRef} type="button" className="session-tree-confirm-cancel" onClick={onCancel}>
        {cancelLabel}
      </button>
    </>
  );
}
