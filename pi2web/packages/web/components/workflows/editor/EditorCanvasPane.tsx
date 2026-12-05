// [agentic-fork] The Editor tab (09-ui.md §3.2): the canvas with the bar of a shown version or a
// builder proposal over it, the first-node prompt of an empty workflow, the footer, and the panels
// beside it (versions, Build with pi, the Node Creator).
import { useMemo } from "react";
import type { WorkflowEditorController } from "@/hooks/workflows/useWorkflowEditor";
import { useI18n } from "@/hooks/useI18n";
import * as ops from "@/lib/workflows/client/editor-ops";
import { BuilderPanel, BuilderPrompt } from "../builder/BuilderPanel";
import { ProposalBar } from "../builder/ProposalBar";
import type { CanvasNodeActions } from "../canvas/CanvasNode";
import { WorkflowCanvas } from "../canvas/WorkflowCanvas";
import { WfIcon } from "../icons";
import { useWorkflows } from "../WorkflowsApp";
import { CanvasFooter } from "./CanvasFooter";
import { NodeCreator } from "./NodeCreator";
import { VersionsPanel } from "./VersionsPanel";

export function EditorCanvasPane({ editor }: { editor: WorkflowEditorController }) {
  const { t } = useI18n();
  const { types } = useWorkflows();
  const { store, workflow, state, mobile, typesByName, preview, builder, versions, dialogs, viewport, editing, run, empty } = editor;
  const { setNdv, setPreviewNdv, setCreator, setMenu } = dialogs;
  const previewing = Boolean(preview);
  const { startRun } = run;
  const { toggleDisabled, remove } = editing;

  const actions = useMemo<CanvasNodeActions>(() => ({
    // In a preview (builder proposal, old version) a node opens read-only, with its previous values.
    open: (name) => (previewing ? setPreviewNdv(name) : setNdv(name)),
    addFromOutput: (name, output) => setCreator({ mode: "action", from: { node: name, output } }),
    addSubNode: (name, port) => setCreator({ mode: "action", subnode: { agent: name, port } }),
    executeStep: (name) => void startRun(name),
    toggleDisabled: (name) => toggleDisabled([name]),
    remove: (name) => remove([name]),
    menu: (name, at) => {
      if (previewing) return;
      if (!store.getSnapshot().selection.includes(name)) store.select([name]);
      setMenu({ kind: "node", name, x: at.x, y: at.y });
    },
    resizeSticky: (name, size) => store.apply("updateParameters", (draft) => {
      const node = draft.nodes.find((entry) => entry.name === name);
      return node ? ops.updateNode(draft, name, { parameters: { ...node.parameters, width: size.width, height: size.height } }) : draft;
    }),
  }), [previewing, setPreviewNdv, setNdv, setCreator, setMenu, startRun, toggleDisabled, remove, store]);

  return (
    <div className="wf-editor-body">
      <div className="wf-canvas-host" ref={viewport.hostRef} onPointerMove={viewport.trackPointer}>
        {versions.view && (
          <div className="wf-proposal wf-version-bar" role="region" aria-label={t("workflows.versions.viewing")}>
            <div className="wf-proposal-head">
              <WfIcon name="history" size={16} />
              <p className="wf-proposal-summary">{t("workflows.versions.viewing")}</p>
              <span className="wf-spacer" />
              <button type="button" className="wf-btn wf-btn-sm" onClick={versions.leave}>{t("workflows.versions.back")}</button>
              <button type="button" className="wf-btn wf-btn-primary wf-btn-sm" onClick={() => void versions.restore()}>{t("workflows.versions.restore")}</button>
            </div>
          </div>
        )}
        {builder.proposal && !versions.view && <ProposalBar key={builder.proposal.id} proposal={builder.proposal} current={workflow} busy={builder.proposalBusy} onAccept={(names) => void builder.accept(names)} onReject={() => void builder.reject()} />}
        <WorkflowCanvas
          agentCatalog={editor.catalogs.agentCatalog}
          workflow={preview?.workflow ?? workflow}
          {...(preview ? { preview: { nodes: preview.nodes, edges: preview.edges }, readOnly: true } : {})}
          types={typesByName}
          run={run.run.view}
          issues={editor.validation.issues}
          serverPorts={editor.validation.serverPorts}
          selection={state.selection}
          actions={actions}
          onInit={viewport.attach}
          onSelect={(names) => store.select(names)}
          onMove={(positions) => store.apply("moveNodes", (draft) => ops.moveNodes(draft, positions))}
          onConnect={(input) => store.apply("connect", (draft) => ops.connect(draft, input))}
          onDisconnect={(input) => store.apply("disconnect", (draft) => ops.disconnect(draft, input))}
          onInsertOnEdge={(edge) => setCreator({ mode: "action", edge })}
          onPaneMenu={(at) => {
            if (!previewing) setMenu({ kind: "pane", x: at.x, y: at.y, flow: viewport.toFlow(at) });
          }}
        />
        {empty && !mobile && !builder.proposal && (
          <div className="wf-empty-canvas">
            <button type="button" className="wf-add-first" onClick={() => setCreator({ mode: "trigger" })}>
              <WfIcon name="plus" size={28} />
              <span>{t("workflows.editor.addFirst")}</span>
            </button>
            {!builder.session && (
              <div className="wf-empty-builder">
                <span className="wf-muted">{t("workflows.builder.orDescribe")}</span>
                <BuilderPrompt busy={builder.busy} onSend={(message) => void builder.send(message)} examples />
              </div>
            )}
          </div>
        )}
        {mobile && <p className="wf-mobile-hint">{t("workflows.editor.mobileHint")}</p>}
        <CanvasFooter editor={editor} />
      </div>
      {versions.panelOpen && (
        <VersionsPanel
          workflowId={workflow.id}
          currentVersionId={workflow.versionId}
          selected={versions.view?.versionId ?? null}
          baseId={versions.base?.versionId ?? null}
          onSelect={versions.select}
          onBase={versions.compareWith}
          onClose={versions.closePanel}
        />
      )}
      {builder.open && (
        <BuilderPanel sessionId={builder.session} busy={builder.busy} empty={empty} onSend={(message) => void builder.send(message)} onClose={builder.close} />
      )}
      {dialogs.creator && (
        <NodeCreator
          types={types}
          mode={dialogs.creator.mode}
          profiles={editor.catalogs.profiles}
          {...(dialogs.creator.subnode ? { subnodePort: dialogs.creator.subnode.port } : {})}
          onClose={() => setCreator(null)}
          onPick={(type, preset) => dialogs.creator && editing.addNode(type, dialogs.creator, preset)}
        />
      )}
    </div>
  );
}
