"use client";

// [agentic-fork] Node Details View (09-ui.md §5): INPUT | Parameters/Settings | OUTPUT in a modal,
// as tabs on the phone. Input shows the chosen parent's latest output; Output the node's own,
// with output tabs, Pin and pin editing.

import { itemsLabel } from "../format";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { buildGraph } from "@/lib/workflows/graph";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import { withDefaults } from "@/lib/workflows/parameters";
import { mainOutputs, outputLabel, resolveNodePorts, type ServerPorts } from "@/lib/workflows/client/ports";
import type { NodePatch } from "@/lib/workflows/client/editor-ops";
import type { AgentRunRecord, BinaryRef, Issue, Item, NodeRun, ParameterValue, Params, RunData, WorkflowFile, WorkflowNode } from "@/lib/workflows/types";
import { NodeTypeIcon, Spinner, WfIcon } from "../icons";
import { ParameterForm } from "../parameters/ParameterForm";
import { CodeEditorContext } from "../parameters/CodeEditor";
import { codeErrorLine } from "@/lib/workflows/client/expression-highlight";
import { ExpressionEnvironmentContext, type ExpressionEnvironment } from "../parameters/ExpressionInput";
import { workflowApi, type AgentCatalogEntry, type CredentialListItem } from "@/lib/workflows/client/api";
import { schemaOf } from "@/lib/workflows/client/data-view";
import { DataModeSwitch, ItemHoverContext, ItemsView, type DataMode } from "./DataPanel";
import type { HoveredItem } from "@/lib/workflows/client/data-view";
import { CredentialsBlock, WebhookBlock, type WebhookInfo } from "./NodeExtras";
import { AgentTranscript, agentCostLine, SaveProfileDialog } from "./AgentExtras";
import { OptionsCwdContext } from "../parameters/dynamic-options";

/** Fields of a Pi Agent with a profile that override it, with the profile's value where known (06 §13). */
const PROFILE_FIELDS: Record<string, { unset: unknown; profile: (entry: AgentCatalogEntry) => string | undefined }> = {
  model: { unset: "", profile: (entry) => entry.model },
  thinking: { unset: "", profile: (entry) => entry.thinking },
  systemPromptMode: { unset: "profile", profile: () => undefined },
  isolation: { unset: "", profile: () => undefined },
};

export function profileOverrides(node: WorkflowNode, values: Params, catalog: Map<string, AgentCatalogEntry> | undefined): Record<string, { unset: ParameterValue; profileValue?: string }> | undefined {
  if (node.type !== "pi.agent") return undefined;
  const name = typeof values.agentProfile === "string" ? values.agentProfile : "";
  if (!name) return undefined;
  const entry = catalog?.get(name);
  const out: Record<string, { unset: ParameterValue; profileValue?: string }> = {};
  for (const [field, rule] of Object.entries(PROFILE_FIELDS)) {
    const value = values[field];
    if (value === undefined || value === rule.unset || value === null) continue;
    const profileValue = entry ? rule.profile(entry) : undefined;
    out[field] = { unset: rule.unset as ParameterValue, ...(profileValue ? { profileValue } : {}) };
  }
  return Object.keys(out).length ? out : undefined;
}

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
  liveSessions?: string[];
  /** After "Save as agent profile". */
  onProfilesChanged?: () => void;
  /** A preview (builder proposal, old version): the node's parameters before, shown where they changed. */
  previousParameters?: Params;
}

/** The parameters whose value differs from before, with both values (preview NDV). */
export function changedParameters(before: Params, after: Params): { name: string; before: unknown; after: unknown }[] {
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return names
    .filter((name) => JSON.stringify(before[name] ?? null) !== JSON.stringify(after[name] ?? null))
    .map((name) => ({ name, before: before[name], after: after[name] }));
}

type Column = "input" | "parameters" | "output";

function lastRun(runData: RunData | undefined, name: string): NodeRun | undefined {
  const runs = runData?.[name];
  return runs?.[runs.length - 1];
}

function formatMs(ms: number | undefined): string {
  if (ms === undefined) return "";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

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

function NodeSettings({ node, readOnly, onSettings }: { node: WorkflowNode; readOnly?: boolean; onSettings?: (patch: NodePatch, coalesceKey?: string) => void }) {
  const { t } = useI18n();
  const set = (patch: NodePatch, key?: string) => onSettings?.(patch, key ? `${node.id}:settings.${key}` : undefined);
  const toggle = (key: "alwaysOutputData" | "executeOnce" | "retryOnFail" | "notesInFlow", label: string) => (
    <label className="wf-setting-row">
      <span>{label}</span>
      <span className="wf-switch">
        <input type="checkbox" role="switch" checked={node[key] === true} disabled={readOnly} onChange={(event) => set({ [key]: event.target.checked || undefined })} />
        <span className="wf-switch-track" aria-hidden="true" />
      </span>
    </label>
  );
  return (
    <div className="wf-form">
      {toggle("alwaysOutputData", t("workflows.settings.alwaysOutputData"))}
      {toggle("executeOnce", t("workflows.settings.executeOnce"))}
      {toggle("retryOnFail", t("workflows.settings.retryOnFail"))}
      {node.retryOnFail && (
        <div className="wf-row wf-indent">
          <label className="wf-field">
            <span className="wf-field-label">{t("workflows.settings.maxTries")}</span>
            <input className="wf-input" type="number" min={1} max={10} value={node.maxTries ?? 3} readOnly={readOnly} onChange={(event) => set({ maxTries: Number(event.target.value) || 3 }, "maxTries")} />
          </label>
          <label className="wf-field">
            <span className="wf-field-label">{t("workflows.settings.waitBetweenTries")}</span>
            <input className="wf-input" type="number" min={0} max={300000} step={100} value={node.waitBetweenTries ?? 1000} readOnly={readOnly} onChange={(event) => set({ waitBetweenTries: Number(event.target.value) || 0 }, "wait")} />
          </label>
        </div>
      )}
      <label className="wf-field">
        <span className="wf-field-label">{t("workflows.settings.onError")}</span>
        <select className="wf-input" value={node.onError ?? "stopWorkflow"} disabled={readOnly} onChange={(event) => set({ onError: event.target.value === "stopWorkflow" ? undefined : event.target.value as NodePatch["onError"] })}>
          <option value="stopWorkflow">{t("workflows.settings.onError.stop")}</option>
          <option value="continueRegularOutput">{t("workflows.settings.onError.continue")}</option>
          <option value="continueErrorOutput">{t("workflows.settings.onError.errorOutput")}</option>
        </select>
      </label>
      <label className="wf-field">
        <span className="wf-field-label">{t("workflows.settings.notes")}</span>
        <textarea className="wf-input" rows={3} value={node.notes ?? ""} readOnly={readOnly} onChange={(event) => set({ notes: event.target.value || undefined }, "notes")} />
      </label>
      {toggle("notesInFlow", t("workflows.settings.notesInFlow"))}
    </div>
  );
}

function InputColumn({ node, workflow, runData, serverPorts, onRunPrevious }: { node: WorkflowNode; workflow: WorkflowFile; runData: RunData | undefined; serverPorts?: ServerPorts; onRunPrevious?: () => void }) {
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

/** An item's files (01 §3): name, type, size, view or download. */
function BinaryList({ items }: { items: readonly Item[] }) {
  const { t } = useI18n();
  const href = (ref: BinaryRef, download: boolean) => {
    if (ref.data !== undefined && !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(ref.id)) return `data:${ref.mimeType};base64,${ref.data}`;
    const execution = ref.id.split(".")[0];
    return `/api/workflows/executions/${encodeURIComponent(execution)}/binary/${encodeURIComponent(ref.id)}${download ? "?download=1" : ""}`;
  };
  return (
    <div className="wf-binaries">
      <h4>{t("workflows.ndv.files")}</h4>
      <ul>
        {items.flatMap((item, index) => Object.entries(item.binary ?? {}).map(([property, ref]) => (
          <li key={`${index}:${property}`}>
            <WfIcon name="file" size={14} />
            <span className="wf-binary-name">{ref.fileName ?? property}</span>
            <span className="wf-data-meta">{[items.length > 1 ? t("workflows.ndv.itemN", { n: index + 1 }) : "", property, ref.mimeType, formatBytes(ref.fileSize)].filter(Boolean).join(" · ")}</span>
            <span className="wf-spacer" />
            {/^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain|application\/json)$/.test(ref.mimeType) && (
              <a className="wf-link" href={href(ref, false)} target="_blank" rel="noreferrer">{t("workflows.ndv.view")}</a>
            )}
            <a className="wf-link" href={href(ref, true)} download={ref.fileName ?? property}>{t("workflows.ndv.download")}</a>
            <BinaryPreview ref_={ref} url={href(ref, false)} />
          </li>
        )))}
      </ul>
    </div>
  );
}

const IMAGE_PREVIEW = /^image\/(png|jpeg|gif|webp)$/;
const TEXT_PREVIEW = /^(text\/|application\/(json|xml|x-ndjson|csv))/;
const TEXT_PREVIEW_CHARS = 2000;

/** A look at the file in place: images as a thumbnail, text as its beginning. */
function BinaryPreview({ ref_: ref, url }: { ref_: BinaryRef; url: string }) {
  const [text, setText] = useState<string | null>(null);
  const isText = TEXT_PREVIEW.test(ref.mimeType);
  useEffect(() => {
    if (!isText) return;
    let live = true;
    if (ref.data !== undefined) {
      try {
        setText(new TextDecoder().decode(Uint8Array.from(atob(ref.data), (char) => char.charCodeAt(0))).slice(0, TEXT_PREVIEW_CHARS));
      } catch {
        setText(null);
      }
      return;
    }
    void fetch(url, { headers: { Range: `bytes=0-${TEXT_PREVIEW_CHARS * 4}` } })
      .then((response) => (response.ok ? response.text() : ""))
      .then((body) => live && setText(body.slice(0, TEXT_PREVIEW_CHARS)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [isText, ref.data, url]);
  if (IMAGE_PREVIEW.test(ref.mimeType)) {
    // eslint-disable-next-line @next/next/no-img-element -- run data, not a static asset
    return <img className="wf-binary-preview" src={url} alt={ref.fileName ?? ""} loading="lazy" />;
  }
  if (isText && text) return <pre className="wf-binary-preview wf-binary-text">{text}{ref.fileSize > TEXT_PREVIEW_CHARS ? "\n…" : ""}</pre>;
  return null;
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function OutputColumn({ node, description, runData, agentRuns, serverPorts, readOnly, workflow, onPin, liveSessions, running }: NodeDetailsViewProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<DataMode>("table");
  const isAgent = node.type === "pi.agent";
  const [view, setView] = useState<"output" | "transcript">(isAgent && running ? "transcript" : "output");
  const [output, setOutput] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const ports = resolveNodePorts(node, description, serverPorts);
  const outputs = mainOutputs(ports);
  const run = lastRun(runData, node.name);
  const pinned = workflow.pinData?.[node.name];
  const items = pinned && output === 0 ? pinned : run?.data?.main?.[output] ?? null;
  const sessions = agentRuns?.filter((entry) => entry.nodeName === node.name) ?? [];
  const sessionIds = sessions.length ? sessions.map((entry) => entry.sessionId) : (run?.metadata?.agentRuns ?? []).map((entry) => entry.sessionId);
  const transcriptSessions = (liveSessions?.filter(Boolean).length ? liveSessions.filter(Boolean) : sessionIds) as string[];
  const costLine = isAgent ? agentCostLine(items, t) : null;

  const saveEdit = () => {
    if (editing === null) return;
    try {
      const parsed: unknown = JSON.parse(editing);
      const list = (Array.isArray(parsed) ? parsed : [parsed]).map((entry) => ({ json: (entry && typeof entry === "object" ? entry : { value: entry }) as Record<string, unknown> }));
      onPin?.(list);
      setEditing(null);
      setEditError(null);
    } catch {
      setEditError(t("workflows.form.invalidJson"));
    }
  };

  return (
    <section className="wf-ndv-col wf-ndv-output" aria-label={t("workflows.ndv.output")}>
      <div className="wf-ndv-col-head">
        {isAgent ? (
          <div className="wf-seg wf-seg-sm" role="tablist" aria-label={t("workflows.ndv.output")}>
            <button type="button" role="tab" aria-selected={view === "output"} className={view === "output" ? "is-on" : ""} onClick={() => setView("output")}>{t("workflows.ndv.output")}</button>
            <button type="button" role="tab" aria-selected={view === "transcript"} className={view === "transcript" ? "is-on" : ""} onClick={() => setView("transcript")}>{t("workflows.agent.transcript")}</button>
          </div>
        ) : <h3>{t("workflows.ndv.output")}</h3>}
        {view === "transcript" ? null : outputs.length > 1 && (
          <div className="wf-seg wf-seg-sm" role="tablist" aria-label={t("workflows.ndv.outputBranch")}>
            {outputs.map((_, index) => (
              <button key={index} type="button" role="tab" aria-selected={output === index} className={output === index ? "is-on" : ""} onClick={() => setOutput(index)}>
                {outputLabel(ports, index) ?? index + 1}
                {run?.data?.main?.[index] ? ` (${run.data.main[index]!.length})` : ""}
              </button>
            ))}
          </div>
        )}
        <span className="wf-spacer" />
        {view === "output" && <DataModeSwitch mode={mode} onMode={setMode} label={t("workflows.ndv.output")} />}
      </div>
      {view === "transcript" ? (
        <AgentTranscript sessionIds={transcriptSessions} running={Boolean(running)} />
      ) : (<>
      <div className="wf-ndv-toolbar">
        {run && <span className="wf-data-meta">{itemsLabel(t, items?.length ?? 0)} · {formatMs(run.executionTime)}{costLine ? ` · ${costLine}` : ""}</span>}
        {pinned && <span className="wf-badge wf-badge-accent"><WfIcon name="pin" size={12} /> {t("workflows.ndv.pinned")}</span>}
        <span className="wf-spacer" />
        {!readOnly && onPin && (pinned || (items && items.length > 0)) && (
          <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" aria-pressed={Boolean(pinned)} onClick={() => onPin(pinned ? undefined : items ?? [])}>
            <WfIcon name="pin" size={14} /> {pinned ? t("workflows.ndv.unpin") : t("workflows.ndv.pin")}
          </button>
        )}
        {!readOnly && onPin && (
          <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => setEditing(JSON.stringify((items ?? []).map((item) => item.json), null, 2))}>
            <WfIcon name="pencil" size={14} /> {t("workflows.ndv.editOutput")}
          </button>
        )}
      </div>
      <div className="wf-ndv-scroll">
        {editing !== null ? (
          <div className="wf-pin-editor">
            <textarea className="wf-input wf-mono" rows={14} value={editing} spellCheck={false} aria-label={t("workflows.ndv.editOutput")} onChange={(event) => setEditing(event.target.value)} />
            {editError && <p className="wf-field-error">{editError}</p>}
            <div className="wf-row">
              <button type="button" className="wf-btn wf-btn-primary wf-btn-sm" onClick={saveEdit}>{t("workflows.ndv.savePin")}</button>
              <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => { setEditing(null); setEditError(null); }}>{t("workflows.cancel")}</button>
            </div>
          </div>
        ) : run?.error ? (
          <div className="wf-error-card" role="alert">
            <p className="wf-error-title"><WfIcon name="alert" size={16} /> {run.error.message}</p>
            {run.error.description && <p>{run.error.description}</p>}
            <p className="wf-muted wf-mono">{[run.error.code, run.error.itemIndex !== undefined ? t("workflows.ndv.errorItem", { index: run.error.itemIndex + 1 }) : ""].filter(Boolean).join(" · ")}</p>
          </div>
        ) : items ? (
          <ItemsView items={items} mode={mode} side="output" />
        ) : run?.executionStatus === "running" ? (
          <p className="wf-muted wf-data-empty"><Spinner size={14} /> {t("workflows.status.running")}</p>
        ) : run?.executionStatus === "waiting" ? (
          <p className="wf-muted wf-data-empty"><WfIcon name="clock" size={14} /> {t("workflows.ndv.waiting")}</p>
        ) : (
          <p className="wf-muted wf-data-empty">{t("workflows.ndv.noOutput")}</p>
        )}
        {editing === null && items?.some((item) => item.binary && Object.keys(item.binary).length) && <BinaryList items={items} />}
        {run?.metadata?.console?.length ? (
          <div className="wf-console">
            <h4>{t("workflows.ndv.console")}</h4>
            <pre>{run.metadata.console.join("\n")}</pre>
          </div>
        ) : null}
        {sessionIds.length > 0 && (
          <div className="wf-sessions">
            <h4>{t("workflows.ndv.agentSessions")}</h4>
            <ul>
              {sessionIds.map((id, index) => (
                <li key={id}>
                  <a href={`/?session=${encodeURIComponent(id)}`} target="_blank" rel="noreferrer" className="wf-link">
                    <WfIcon name="external" size={13} /> {t("workflows.ndv.openSession", { n: index + 1 })}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      </>)}
    </section>
  );
}
