// [agentic-fork] Node Details View (09-ui.md §5): INPUT | Parameters/Settings | OUTPUT in a modal,
// as tabs on the phone. Input shows the chosen parent's latest output; Output the node's own,
// with output tabs, Pin and pin editing.

import { changedParameters, lastRun, profileOverrides } from "@/lib/workflows/client/ndv";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { buildGraph } from "@/lib/workflows/graph";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import { withDefaults } from "@/lib/workflows/parameters";
import type { ServerPorts } from "@/lib/workflows/client/ports";
import type { NodePatch } from "@/lib/workflows/client/editor-ops";
import type {
  AgentRunRecord,
  Issue,
  Item,
  ParameterValue,
  Params,
  RunData,
  WorkflowFile,
  WorkflowNode,
} from "@/lib/workflows/types";
import { NodeTypeIcon, Spinner, WfIcon } from "../icons";
import { ParameterForm } from "../parameters/ParameterForm";
import { CodeEditorContext } from "../parameters/CodeEditor";
import { codeErrorLine } from "@/lib/workflows/client/expression-highlight";
import { ExpressionEnvironmentContext, type ExpressionEnvironment } from "../parameters/ExpressionInput";
import { workflowApi, type AgentCatalogEntry, type CredentialListItem } from "@/lib/api/workflows";
import { schemaOf } from "@/lib/workflows/client/data-view";
import { ItemHoverContext } from "./DataPanel";
import type { HoveredItem } from "@/lib/workflows/client/data-view";
import { CredentialsBlock, WebhookBlock, type WebhookInfo } from "./NodeExtras";
import { SaveProfileDialog } from "./AgentExtras";
import { OptionsCwdContext } from "@/hooks/workflows/useDynamicOptions";
import { NodeSettings } from "./NodeSettings";
import { InputColumn } from "./InputColumn";
import { OutputColumn } from "./OutputColumn";

export interface NodeDetailsViewProps {
  node: WorkflowNode;
  /** Agent profiles by name: a Pi Agent's fields that override its profile get a marker (06 §13). */
  agentCatalog?: Map<string, AgentCatalogEntry>;
  description: NodeTypeDescription | undefined;
  workflow: WorkflowFile;
  runData: RunData | undefined;
  agentRuns?: AgentRunRecord[];
  serverPorts?: ServerPorts;
  issues: Issue[];
  readOnly?: boolean;
  running?: boolean;
  onClose: () => void;
  onRename?: (name: string) => void;
  onParameter?: (name: string, value: ParameterValue | undefined, coalesceKey: string) => void;
  onSettings?: (patch: NodePatch, coalesceKey?: string) => void;
  onExecuteStep?: () => void;
  onPin?: (items: Item[] | undefined) => void;
  credentials?: CredentialListItem[];
  onCredential?: (name: string, reference: { id: string; name: string } | undefined) => void;
  onCredentialsChanged?: () => void;
  webhook?: WebhookInfo;
  /** Sessions of the agent's current run, live (by item). */
  liveSessions?: string[] | undefined;
  /** After "Save as agent profile". */
  onProfilesChanged?: () => void;
  /** A preview (builder proposal, old version): the node's parameters before, shown where they changed. */
  previousParameters?: Params;
}

type Column = "input" | "parameters" | "output";

export function NodeDetailsView(props: NodeDetailsViewProps) {
  const { node, description, workflow, runData, readOnly, onClose } = props;
  const { t } = useI18n();
  const mobile = useIsMobile();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<"parameters" | "settings">("parameters");
  const [column, setColumn] = useState<Column>("parameters");
  const [hoveredItem, setHoveredItem] = useState<HoveredItem | null>(null);
  // The code editor's suggestions name the other nodes; a failed run marks its line (04 §1).
  const codeContext = useMemo(() => {
    const error = lastRun(runData, node.name)?.error;
    const errorLine = node.type === "core.code" ? codeErrorLine(error) : undefined;
    return { nodeNames: workflow.nodes.filter((entry) => entry.name !== node.name).map((entry) => entry.name), ...(errorLine !== undefined ? { errorLine } : {}) };
  }, [workflow.nodes, node.name, node.type, runData]);
  const [name, setName] = useState(node.name);
  useEffect(() => setName(node.name), [node.name]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => previous?.focus?.();
  }, []);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !dialogRef.current) return;
    const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex='0']")];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const isTrigger = description?.isTrigger ?? false;
  const isSticky = node.type === "core.stickyNote";
  const isSub = description?.group.includes("subnode") ?? false;
  const isAgent = node.type === "pi.agent";
  const [saveProfile, setSaveProfile] = useState(false);
  // Options of agents and their sub-nodes (profiles, skills, MCP servers) follow the agent's folder.
  const optionsCwd = useMemo(() => {
    const fixed = (value: unknown) => (typeof value === "string" && value && !value.startsWith("=") ? value : undefined);
    if (isAgent) return fixed(node.parameters.cwd);
    if (!isSub) return undefined;
    const targets = Object.values(workflow.connections[node.name] ?? {}).flat().flat().filter(Boolean) as { node: string }[];
    const agent = workflow.nodes.find((candidate) => candidate.type === "pi.agent" && targets.some((target) => target.node === candidate.name));
    return fixed(agent?.parameters.cwd);
  }, [isAgent, isSub, node, workflow]);
  const nodeIssues = props.issues.filter((issue) => issue.nodeName === node.name);
  const values = useMemo(() => withDefaults(description?.properties ?? [], node.parameters), [description, node.parameters]);
  const commitName = () => {
    if (name.trim() && name !== node.name) props.onRename?.(name);
    else setName(node.name);
  };

  // Autocomplete and preview see the parents' latest output and every upstream node (03 §5).
  const expressionEnv = useMemo<ExpressionEnvironment>(() => {
    const graph = buildGraph(workflow);
    const upstream: string[] = [];
    const seen = new Set<string>([node.name]);
    let frontier = [node.name];
    while (frontier.length) {
      const next: string[] = [];
      for (const name of frontier) {
        for (const parent of graph.parents.get(name) ?? []) {
          if (seen.has(parent.node)) continue;
          seen.add(parent.node);
          upstream.push(parent.node);
          next.push(parent.node);
        }
      }
      frontier = next;
    }
    const output = (name: string): Item[] => {
      const run = lastRun(runData, name);
      return run?.data?.main?.[0] ?? workflow.pinData?.[name] ?? [];
    };
    const firstParent = graph.parents.get(node.name)?.find((edge) => edge.inputIndex === 0) ?? graph.parents.get(node.name)?.[0];
    const inputItems = firstParent ? (lastRun(runData, firstParent.node)?.data?.main?.[firstParent.outputIndex] ?? workflow.pinData?.[firstParent.node] ?? []) : [];
    const hasData = upstream.some((name) => output(name).length > 0);
    return {
      fields: schemaOf(inputItems),
      nodes: upstream,
      nodeFields: (name) => schemaOf(output(name)),
      hasData,
      preview: (expression) => workflowApi.previewExpression({ workflow, nodeName: node.name, expression, ...(runData ? { runData } : {}) }),
    };
  }, [workflow, node.name, runData]);

  const parameters = (
    <section className="wf-ndv-col wf-ndv-params" aria-label={t("workflows.ndv.parameters")}>
      {!isSticky && (
        <div className="wf-seg wf-ndv-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "parameters"} className={tab === "parameters" ? "is-on" : ""} onClick={() => setTab("parameters")}>{t("workflows.ndv.parameters")}</button>
          <button type="button" role="tab" aria-selected={tab === "settings"} className={tab === "settings" ? "is-on" : ""} onClick={() => setTab("settings")}>{t("workflows.ndv.settings")}</button>
        </div>
      )}
      {!description && <p className="wf-banner wf-banner-warning">{t("workflows.ndv.unknownType", { type: node.type })}</p>}
      {nodeIssues.length > 0 && (
        <ul className="wf-issues">
          {nodeIssues.map((issue, index) => <li key={index} className={`wf-issue is-${issue.severity}`}><WfIcon name="alert" size={14} /> {issue.message}</li>)}
        </ul>
      )}
      <div className="wf-ndv-scroll">
        {tab === "parameters" || isSticky ? (
          <OptionsCwdContext.Provider value={optionsCwd}>
          <ExpressionEnvironmentContext.Provider value={expressionEnv}>
            {props.webhook && <WebhookBlock info={props.webhook} readOnly={readOnly} />}
            {props.credentials && props.onCredential && (
              <CredentialsBlock node={node} description={description} credentials={props.credentials} readOnly={readOnly} onChange={props.onCredential} onCreated={() => props.onCredentialsChanged?.()} />
            )}
            {props.previousParameters && (() => {
              const changes = changedParameters(props.previousParameters, node.parameters);
              if (!changes.length) return null;
              return (
                <details className="wf-param-changes" open>
                  <summary>{t("workflows.ndv.changedParameters", { count: changes.length })}</summary>
                  <table className="wf-table">
                    <thead><tr><th scope="col">{t("workflows.ndv.parameter")}</th><th scope="col">{t("workflows.builder.before")}</th><th scope="col">{t("workflows.builder.after")}</th></tr></thead>
                    <tbody>
                      {changes.map((change) => (
                        <tr key={change.name}>
                          <td>{change.name}</td>
                          <td className="wf-mono wf-cell-before">{change.before === undefined ? "—" : JSON.stringify(change.before)}</td>
                          <td className="wf-mono wf-cell-after">{change.after === undefined ? "—" : JSON.stringify(change.after)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              );
            })()}
            <CodeEditorContext.Provider value={codeContext}>
            <ParameterForm properties={description?.properties ?? []} values={values} nodeType={node.type} readOnly={readOnly}
              overrides={profileOverrides(node, values, props.agentCatalog)}
              onChange={(param, value, key) => props.onParameter?.(param, value, `${node.id}:${key}`)} />
            </CodeEditorContext.Provider>
          </ExpressionEnvironmentContext.Provider>
          </OptionsCwdContext.Provider>
        ) : (
          <NodeSettings node={node} readOnly={readOnly} onSettings={props.onSettings} />
        )}
      </div>
    </section>
  );

  const hoverValue = useMemo(() => ({ hovered: hoveredItem, setHovered: setHoveredItem }), [hoveredItem]);
  const input = isTrigger || isSticky || isSub ? null : <InputColumn node={node} workflow={workflow} runData={runData} serverPorts={props.serverPorts} onRunPrevious={readOnly ? undefined : props.onExecuteStep} />;
  const output = isSticky || isSub ? null : <OutputColumn {...props} />;

  return (
    <div className="wf-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={dialogRef} className="wf-ndv" role="dialog" aria-modal="true" aria-label={t("workflows.ndv.title", { name: node.name })} onKeyDown={onKeyDown}>
        <header className="wf-ndv-head">
          <NodeTypeIcon icon={description?.icon} size={20} />
          <input
            className="wf-ndv-name"
            value={name}
            aria-label={t("workflows.ndv.name")}
            readOnly={readOnly}
            onChange={(event) => setName(event.target.value)}
            onBlur={commitName}
            onKeyDown={(event) => {
              if (event.key === "Enter") (event.target as HTMLInputElement).blur();
            }}
          />
          <span className="wf-ndv-type">{description?.displayName ?? node.type}</span>
          <span className="wf-spacer" />
          {isAgent && !readOnly && (
            <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => setSaveProfile(true)}>
              <WfIcon name="bot" size={14} /> {t("workflows.agent.saveProfile")}
            </button>
          )}
          {!readOnly && !isSticky && props.onExecuteStep && (
            <button type="button" className="wf-btn wf-btn-primary wf-btn-sm" onClick={props.onExecuteStep} disabled={props.running}>
              {props.running ? <Spinner size={14} /> : <WfIcon name="play" size={14} />} {t("workflows.ndv.executeStep")}
            </button>
          )}
          <button type="button" className="wf-icon-btn" onClick={onClose} aria-label={t("workflows.close")} data-autofocus>
            <WfIcon name="x" size={18} />
          </button>
        </header>
        {saveProfile && (
          <SaveProfileDialog workflow={workflow} node={node} onClose={() => setSaveProfile(false)} onSaved={(name) => {
            setSaveProfile(false);
            props.onParameter?.("agentProfile", name, `${node.id}:agentProfile`);
            props.onProfilesChanged?.();
          }} />
        )}
        {mobile ? (
          <>
            <div className="wf-seg wf-ndv-mobile-tabs" role="tablist">
              {(["input", "parameters", "output"] as const).filter((entry) => (entry === "input" ? input : entry === "output" ? output : true)).map((entry) => (
                <button key={entry} type="button" role="tab" aria-selected={column === entry} className={column === entry ? "is-on" : ""} onClick={() => setColumn(entry)}>
                  {t(`workflows.ndv.${entry}`)}
                </button>
              ))}
            </div>
            <div className="wf-ndv-body is-mobile">{column === "input" ? input : column === "output" ? output : parameters}</div>
          </>
        ) : (
          <ItemHoverContext.Provider value={hoverValue}>
            <div className={`wf-ndv-body${input ? "" : " no-input"}${output ? "" : " no-output"}`}>
              {input}
              {parameters}
              {output}
            </div>
          </ItemHoverContext.Provider>
        )}
      </div>
    </div>
  );
}
