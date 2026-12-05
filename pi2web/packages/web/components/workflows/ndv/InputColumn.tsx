// [agentic-fork] The Node Details View's INPUT column: the chosen parent's latest output.

import { itemsLabel } from "@/lib/workflows/client/format";
import { lastRun } from "@/lib/workflows/client/ndv";
import { useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { buildGraph } from "@/lib/workflows/graph";
import { type ServerPorts } from "@/lib/workflows/client/ports";
import type { RunData, WorkflowFile, WorkflowNode } from "@/lib/workflows/types";
import { WfIcon } from "../icons";
import { DataModeSwitch, ItemsView, type DataMode } from "./DataPanel";

export function InputColumn({ node, workflow, runData, serverPorts, onRunPrevious }: { node: WorkflowNode; workflow: WorkflowFile; runData: RunData | undefined; serverPorts?: ServerPorts; onRunPrevious?: () => void }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<DataMode>("schema");
  const parents = useMemo(() => buildGraph(workflow).parents.get(node.name) ?? [], [workflow, node.name]);
  const [parentKey, setParentKey] = useState(0);
  const edge = parents[Math.min(parentKey, parents.length - 1)];
  const run = edge ? lastRun(runData, edge.node) : undefined;
  const items = run?.data?.main?.[edge?.outputIndex ?? 0] ?? null;
  void serverPorts;
  return (
    <section className="wf-ndv-col wf-ndv-input" aria-label={t("workflows.ndv.input")}>
      <div className="wf-ndv-col-head">
        <h3>{t("workflows.ndv.input")}</h3>
        {parents.length > 1 && (
          <select className="wf-input wf-input-narrow" value={parentKey} aria-label={t("workflows.ndv.parent")} onChange={(event) => setParentKey(Number(event.target.value))}>
            {parents.map((parent, index) => <option key={`${parent.node}:${parent.outputIndex}:${parent.inputIndex}`} value={index}>{parent.node}</option>)}
          </select>
        )}
        {parents.length === 1 && <span className="wf-muted">{edge.node}</span>}
        <span className="wf-spacer" />
        <DataModeSwitch mode={mode} onMode={setMode} label={t("workflows.ndv.input")} />
      </div>
      <div className="wf-ndv-scroll">
        {!parents.length ? (
          <p className="wf-muted wf-data-empty">{t("workflows.ndv.noParents")}</p>
        ) : items ? (
          <>
            <p className="wf-data-meta">{itemsLabel(t, items.length)}</p>
            <ItemsView items={items} mode={mode} side="input" dragSource={{ node: edge.node, direct: parents.length === 1 || edge.inputIndex === 0 }} />
          </>
        ) : (
          <div className="wf-data-empty">
            <p className="wf-muted">{t("workflows.ndv.noInputData")}</p>
            {onRunPrevious && <button type="button" className="wf-btn wf-btn-sm" onClick={onRunPrevious}><WfIcon name="play" size={14} /> {t("workflows.ndv.runPrevious")}</button>}
          </div>
        )}
      </div>
    </section>
  );
}
