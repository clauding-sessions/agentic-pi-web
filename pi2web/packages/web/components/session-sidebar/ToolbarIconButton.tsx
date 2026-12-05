import type { ReactNode, Ref } from "react";

/**
 * A key of the files' actions: in the files section's header row below the
 * sessions, or in the files tab's row under the project and worktree.
 */
export function ToolbarIconButton({
  ref,
  onClick,
  title,
  disabled,
  pressed,
  expanded,
  controls,
  menu,
  done,
  className,
  children,
}: {
  ref?: Ref<HTMLButtonElement>;
  onClick: () => void;
  title: string;
  disabled?: boolean;
  /** A toggle's state: shown pressed (accent) and exposed as aria-pressed. */
  pressed?: boolean;
  /** What it opens is open (the file search): shown as pressed, exposed as aria-expanded. */
  expanded?: boolean;
  /** The id of what it opens. */
  controls?: string;
  /** It opens a menu (the Upload key's files or folder): `expanded` says whether it is open. */
  menu?: boolean;
  /** Brief confirmation after an action (refresh). */
  done?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-controls={controls}
      aria-haspopup={menu ? "menu" : undefined}
      className={`sidebar-tool-button${pressed || expanded ? " is-active" : ""}${done ? " is-done" : ""}${className ? ` ${className}` : ""}`}
    >
      {children}
    </button>
  );
}
