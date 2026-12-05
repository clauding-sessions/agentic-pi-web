// [agentic-fork] A node's details over the editor (09-ui.md §4): the open node with its run data,
// credentials and webhook addresses, every change one undo step; or, during a preview, the
// previewed node read-only with its previous values.
import { useMemo } from "react";
import type { WorkflowEditorController } from "@/hooks/workflows/useWorkflowEditor";
import * as ops from "@/lib/workflows/client/editor-ops";
import { webhookAddress } from "@/lib/workflows/client/webhook-address";
import type { WorkflowNode } from "@/lib/workflows/types";
import { withKey } from "@pi2web/shared/record-keys";
import { NodeDetailsView } from "../ndv/NodeDetailsView";
import type { WebhookInfo } from "../ndv/NodeExtras";

/** During a preview: the previewed node, read-only, with its previous values when it changed. */
export function PreviewNodeDetails({ editor }: { editor: WorkflowEditorController }) {
  const { workflow, preview, versions, dialogs } = editor;
  const node = dialogs.previewNdv && preview ? preview.workflow.nodes.find((entry) => entry.name === dialogs.previewNdv) : undefined;
  if (!node || !preview) return null;
  const before = versions.view ? versions.base?.workflow ?? workflow : workflow;
  return (
    <NodeDetailsView
      node={node}
      agentCatalog={editor.catalogs.agentCatalog}
      description={editor.typesByName.get(node.type)}
      workflow={preview.workflow}
      runData={undefined}
      issues={[]}
      readOnly
      {...(preview.nodes.get(node.name) === "changed" ? { previousParameters: before.nodes.find((entry) => entry.id === node.id || entry.name === node.name)?.parameters ?? {} } : {})}
      onClose={() => dialogs.setPreviewNdv(null)}
    />
  );
}

/** The open node of the current workflow. */
export function EditorNodeDetails({ editor }: { editor: WorkflowEditorController }) {
  const { ndv } = editor.dialogs;
  const node = ndv ? editor.workflow.nodes.find((entry) => entry.name === ndv) : undefined;
  return node ? <OpenNodeDetails editor={editor} node={node} /> : null;
}

function OpenNodeDetails({ editor, node }: { editor: WorkflowEditorController; node: WorkflowNode }) {
  const { store, workflow, typesByName, run, validation, catalogs, dialogs, editing, testWebhook } = editor;
  const { activation, webhookBase } = editor.persistence;
  const { listening, listen, stopListening } = testWebhook;
  const webhook = useMemo<WebhookInfo | undefined>(() => {
    if (!typesByName.get(node.type)?.isWebhook) return undefined;
    return {
      ...webhookAddress(node, webhookBase),
      active: activation.active,
      ...(listening && listening.node === node.name ? { listening: { url: listening.url, expiresAt: listening.expiresAt } } : {}),
      onListen: () => void listen(node.name),
      onStop: stopListening,
    };
  }, [node, typesByName, webhookBase, activation.active, listening, listen, stopListening]);

  return (
    <NodeDetailsView
      node={node}
      agentCatalog={catalogs.agentCatalog}
      description={typesByName.get(node.type)}
      workflow={workflow}
      runData={run.run.detail?.runData}
      agentRuns={run.run.detail?.agentRuns}
      serverPorts={validation.serverPorts}
      issues={validation.issues}
      running={run.running}
      onClose={() => dialogs.setNdv(null)}
      onRename={(next) => dialogs.setNdv(editing.rename(node.name, next))}
      onParameter={(name, value, key) => store.apply("updateParameters", (draft) => ops.setParameter(draft, node.name, name, value), { coalesceKey: key })}
      onSettings={(patch, key) => store.apply("updateSettings", (draft) => ops.updateNode(draft, node.name, patch), key ? { coalesceKey: key } : {})}
      onExecuteStep={() => void run.startRun(node.name)}
      onPin={(items) => store.apply("pin", (draft) => ops.setPinData(draft, node.name, items))}
      credentials={catalogs.credentials}
      onCredential={(name, reference) => store.apply("updateSettings", (draft) => {
        const current = draft.nodes.find((entry) => entry.name === node.name)?.credentials ?? {};
        const next = withKey(current, name, reference || undefined);
        return ops.updateNode(draft, node.name, { credentials: Object.keys(next).length ? next : undefined });
      })}
      onCredentialsChanged={catalogs.loadCredentials}
      onProfilesChanged={catalogs.loadProfiles}
      liveSessions={run.run.view.nodes[node.name]?.sessions}
      {...(webhook ? { webhook } : {})}
    />
  );
}
