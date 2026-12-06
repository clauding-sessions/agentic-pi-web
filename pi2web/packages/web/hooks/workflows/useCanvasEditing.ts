// [agentic-fork] Changes to the canvas (09-ui.md §3.3), each one undo step of the EditorStore: add
// a node where the Node Creator was opened, paste and duplicate, pin, disable, delete, a sticky
// note, tidy up, and moving the selection with the arrow keys.
import { useCallback, useMemo } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { CredentialListItem } from "@/lib/api/workflows";
import { copyFragment, parseFragment, pasteFragment, rememberCopiedFragment, type WorkflowFragment } from "@/lib/workflows/client/clipboard";
import * as ops from "@/lib/workflows/client/editor-ops";
import type { EditorStore } from "@/lib/workflows/client/editor-store";
import type { ShowBanner } from "@/lib/workflows/client/editor-ui";
import { tidyUp } from "@/lib/workflows/client/layout";
import { nodeBox } from "@/lib/workflows/client/node-box";
import { firstNode, neighbourIn, newNodePosition, projectFolderParameters, shiftRightOf, type CreatorPreset, type CreatorRequest, type Direction } from "@/lib/workflows/client/node-placement";
import { defaultNodeName } from "@/lib/workflows/client/node-search";
import { randomId } from "@/lib/random-id";
import { mainOutputs, resolveNodePorts, type ServerPorts } from "@/lib/workflows/client/ports";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import type { Item, WorkflowNode } from "@/lib/workflows/types";
import type { CanvasViewport } from "./useCanvasViewport";

interface Options {
  store: EditorStore;
  viewport: CanvasViewport;
  typesByName: Map<string, NodeTypeDescription>;
  serverPorts: ServerPorts;
  /** A project workflow's folder. */
  projectCwd: string | undefined;
  credentials: CredentialListItem[];
  lastOutput: (name: string) => Item[] | undefined;
  setBanner: ShowBanner;
  /** Called with the added node; it opens the node unless it needs no settings. */
  onAdded: (name: string, openDetails: boolean) => void;
}

export function useCanvasEditing({ store, viewport, typesByName, serverPorts, projectCwd, credentials, lastOutput, setBanner, onAdded }: Options) {
  const { t } = useI18n();

  const boxOfNode = useCallback((node: WorkflowNode) => nodeBox(node, typesByName.get(node.type)), [typesByName]);
  const boxOf = useCallback((name: string) => {
    const node = store.getSnapshot().workflow.nodes.find((entry) => entry.name === name);
    return node ? boxOfNode(node) : { width: 100, height: 100 };
  }, [store, boxOfNode]);

  const addNode = useCallback((type: NodeTypeDescription, request: CreatorRequest, preset?: CreatorPreset) => {
    const current = store.getSnapshot().workflow;
    const { subnode, from, edge } = request;
    const outputsOf = (node: WorkflowNode) => mainOutputs(resolveNodePorts(node, typesByName.get(node.type), serverPorts)).length;
    const position = newNodePosition(current, request, viewport.center(), boxOfNode, outputsOf);
    let added = "";
    store.apply(edge ? "insertNode" : "addNodes", (draft) => {
      const parameters = { ...projectFolderParameters(type, projectCwd), ...(preset?.parameters ?? {}) };
      const result = ops.addNode(draft, { type: type.type, typeVersion: type.defaultVersion, name: preset?.name ?? defaultNodeName(type), position, webhook: type.isWebhook, ...(Object.keys(parameters).length ? { parameters } : {}) });
      added = result.node.name;
      let next = result.workflow;
      if (subnode) next = ops.connect(next, { source: added, sourceOutput: 0, target: subnode.agent, targetInput: 0, type: subnode.port });
      if (from) next = ops.connect(next, { source: from.node, sourceOutput: from.output, target: added, targetInput: 0 });
      if (edge) {
        next = ops.insertOnConnection(next, edge, added);
        next = ops.moveNodes(next, shiftRightOf(next, added, result.node.position[0]));
      }
      return next;
    }, { selection: [] });
    store.select(added ? [added] : []);
    onAdded(added, Boolean(added) && type.type !== "core.stickyNote" && !(subnode && preset));
  }, [store, viewport, typesByName, serverPorts, projectCwd, boxOfNode, onAdded]);

  const copy = useCallback((fragment: WorkflowFragment) => {
    const text = JSON.stringify(fragment, null, 2);
    rememberCopiedFragment(text);
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  }, []);

  /** Pastes a copied fragment at `at` (else at the pointer); false when the text is none. */
  const paste = useCallback((text: string | null, at?: [number, number]) => {
    const fragment = text ? parseFragment(text) : null;
    if (!fragment || !fragment.nodes.length) return false;
    let pasted: string[] = [];
    let dropped: string[] = [];
    store.apply("paste", (draft) => {
      const result = pasteFragment(draft, fragment, at ?? viewport.pointerAt(), new Set(credentials.map((entry) => entry.id)));
      pasted = result.names;
      dropped = result.droppedCredentials;
      // A pasted webhook gets a fresh webhook id, or two workflows would claim one path.
      const names = new Set(result.names);
      return {
        ...result.workflow,
        nodes: result.workflow.nodes.map((node) => (names.has(node.name) && typesByName.get(node.type)?.isWebhook && !node.webhookId ? { ...node, webhookId: randomId() } : node)),
      };
    });
    store.select(pasted);
    if (dropped.length) setBanner({ kind: "info", text: t("workflows.editor.credentialsDropped", { nodes: dropped.join(", ") }) });
    return true;
  }, [store, viewport, t, typesByName, credentials, setBanner]);

  const togglePin = useCallback((name: string) => {
    const pinned = store.getSnapshot().workflow.pinData?.[name];
    const items = pinned ? undefined : lastOutput(name);
    if (!pinned && !items) {
      setBanner({ kind: "info", text: t("workflows.editor.nothingToPin") });
      return;
    }
    store.apply("pin", (draft) => ops.setPinData(draft, name, items));
  }, [store, lastOutput, t, setBanner]);

  const toggleDisabled = useCallback((names: string[]) => {
    if (!names.length) return;
    store.apply("toggleDisabled", (draft) => {
      const allDisabled = names.every((name) => draft.nodes.find((node) => node.name === name)?.disabled);
      return names.reduce((next, name) => ops.updateNode(next, name, { disabled: allDisabled ? undefined : true }), draft);
    });
  }, [store]);

  const remove = useCallback((names: string[]) => {
    if (names.length) store.apply("removeNodes", (draft) => ops.removeNodes(draft, names), { selection: [] });
  }, [store]);

  const duplicate = useCallback((names: string[]) => {
    if (names.length) paste(JSON.stringify(copyFragment(store.getSnapshot().workflow, names)));
  }, [store, paste]);

  const addSticky = useCallback((at?: [number, number]) => {
    const sticky = typesByName.get("core.stickyNote");
    if (sticky) addNode(sticky, { mode: "all", at: at ?? viewport.center() });
  }, [typesByName, addNode, viewport]);

  const tidy = useCallback(() => {
    store.apply("tidyUp", (draft) => tidyUp(draft, boxOf));
    window.setTimeout(() => viewport.zoom("zoomFit"), 50);
  }, [store, boxOf, viewport]);

  const moveSelection = useCallback((direction: Direction) => {
    const current = store.getSnapshot();
    const from = current.selection[0];
    if (!from) {
      const first = firstNode(current.workflow);
      if (first) store.select([first.name]);
      return;
    }
    const next = neighbourIn(current.workflow, from, direction);
    if (!next) return;
    store.select([next]);
    const node = current.workflow.nodes.find((entry) => entry.name === next);
    if (node) viewport.reveal(node.position, boxOf(node.name));
  }, [store, boxOf, viewport]);

  const rename = useCallback((name: string, next: string) => {
    let renamed = name;
    store.apply("rename", (draft) => {
      const result = ops.renameNode(draft, name, next);
      renamed = result.name;
      return result.workflow;
    });
    return renamed;
  }, [store]);

  return useMemo(
    () => ({ addNode, copy, paste, togglePin, toggleDisabled, remove, duplicate, addSticky, tidy, moveSelection, rename }),
    [addNode, copy, paste, togglePin, toggleDisabled, remove, duplicate, addSticky, tidy, moveSelection, rename],
  );
}

export type CanvasEditing = ReturnType<typeof useCanvasEditing>;
