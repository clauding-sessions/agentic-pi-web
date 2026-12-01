// [agentic-fork] The editor's state (09-ui.md §3.3): the workflow being edited, the selection, the
// dirty flag and an undo history of 100 steps. Read through useSyncExternalStore; every change
// goes through `apply()` with a command name, and consecutive changes that carry the same
// `coalesceKey` within 500 ms (typing in one parameter field) become one undo step.

import type { WorkflowFile } from "../types";

export const HISTORY_LIMIT = 100;
export const COALESCE_MS = 500;

export type EditorCommand =
  | "addNodes"
  | "removeNodes"
  | "moveNodes"
  | "updateParameters"
  | "updateSettings"
  | "connect"
  | "disconnect"
  | "rename"
  | "paste"
  | "duplicate"
  | "toggleDisabled"
  | "pin"
  | "tidyUp"
  | "insertNode"
  | "workflowMeta"
  | "builder"
  | "replace";

export interface EditorState {
  workflow: WorkflowFile;
  /** JSON of the last saved workflow; dirty means the current one differs. */
  savedJson: string;
  dirty: boolean;
  selection: string[];
  canUndo: boolean;
  canRedo: boolean;
  lastCommand?: EditorCommand;
}

interface HistoryEntry {
  workflow: WorkflowFile;
  selection: string[];
  command: EditorCommand;
}

/** What is compared for "dirty": the parts the user edits, not server bookkeeping. */
export function editableJson(workflow: WorkflowFile): string {
  const { nodes, connections, settings, pinData, name, tags } = workflow;
  return JSON.stringify({ name, tags, nodes, connections, settings, pinData });
}

export class EditorStore {
  private state: EditorState;
  private readonly past: HistoryEntry[] = [];
  private readonly future: HistoryEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private lastKey: string | undefined;
  private lastAt = 0;

  constructor(workflow: WorkflowFile, private readonly now: () => number = () => Date.now()) {
    const savedJson = editableJson(workflow);
    this.state = { workflow, savedJson, dirty: false, selection: [], canUndo: false, canRedo: false };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): EditorState => this.state;

  private set(next: Partial<EditorState>): void {
    const workflow = next.workflow ?? this.state.workflow;
    const savedJson = next.savedJson ?? this.state.savedJson;
    this.state = {
      ...this.state,
      ...next,
      dirty: editableJson(workflow) !== savedJson,
      canUndo: this.past.length > 0,
      canRedo: this.future.length > 0,
    };
    for (const listener of this.listeners) listener();
  }

  /** Applies a change as an undo step. Returns false (and records nothing) when nothing changed. */
  apply(command: EditorCommand, change: (workflow: WorkflowFile) => WorkflowFile, options: { coalesceKey?: string; selection?: string[] } = {}): boolean {
    const before = this.state.workflow;
    const after = change(before);
    if (after === before || editableJson(after) === editableJson(before)) {
      if (options.selection) this.set({ selection: options.selection });
      return false;
    }
    const at = this.now();
    const coalesce = options.coalesceKey !== undefined && options.coalesceKey === this.lastKey && at - this.lastAt < COALESCE_MS && this.past.length > 0;
    if (!coalesce) {
      this.past.push({ workflow: before, selection: this.state.selection, command });
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
    }
    this.future.length = 0;
    this.lastKey = options.coalesceKey;
    this.lastAt = at;
    const names = new Set(after.nodes.map((node) => node.name));
    const selection = (options.selection ?? this.state.selection).filter((name) => names.has(name));
    this.set({ workflow: after, selection, lastCommand: command });
    return true;
  }

  undo(): boolean {
    const entry = this.past.pop();
    if (!entry) return false;
    this.future.push({ workflow: this.state.workflow, selection: this.state.selection, command: entry.command });
    this.lastKey = undefined;
    this.set({ workflow: entry.workflow, selection: entry.selection, lastCommand: entry.command });
    return true;
  }

  redo(): boolean {
    const entry = this.future.pop();
    if (!entry) return false;
    this.past.push({ workflow: this.state.workflow, selection: this.state.selection, command: entry.command });
    this.lastKey = undefined;
    this.set({ workflow: entry.workflow, selection: entry.selection, lastCommand: entry.command });
    return true;
  }

  select(selection: string[]): void {
    const same = selection.length === this.state.selection.length && selection.every((name, index) => name === this.state.selection[index]);
    if (!same) this.set({ selection });
  }

  /** After a save: the server's copy (new versionId, timestamps) becomes the clean state. */
  markSaved(saved: WorkflowFile): void {
    const current = this.state.workflow;
    const unchanged = editableJson(current) === editableJson(saved);
    // Keep edits made while the save was in flight; take the server's bookkeeping fields.
    const workflow = unchanged ? saved : { ...current, versionId: saved.versionId, updatedAt: saved.updatedAt, createdAt: saved.createdAt, active: saved.active };
    this.set({ workflow, savedJson: editableJson(saved) });
  }

  /**
   * "Keep my version" after an external change: the next save goes against the server's newer
   * version and so replaces it; the edits and the history stay.
   */
  rebase(versionId: string): void {
    this.set({ workflow: { ...this.state.workflow, versionId }, savedJson: "" });
  }

  /** Replaces everything (reload after an external change); clears the history. */
  reset(workflow: WorkflowFile): void {
    this.past.length = 0;
    this.future.length = 0;
    this.lastKey = undefined;
    this.set({ workflow, savedJson: editableJson(workflow), selection: [] });
  }
}
