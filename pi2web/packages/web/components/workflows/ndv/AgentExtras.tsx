// [agentic-fork] The Pi Agent's parts of the NDV (06 §13): the live transcript of its session (the
// chat panel, with steer and stop), the cost line, and "Save as agent profile" (06 §2).

import { lazyComponent } from "@/lib/lazy-component";
import { useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi } from "@/lib/workflows/client/api";
import type { Item, WorkflowFile, WorkflowNode } from "@/lib/workflows/types";
import { formatCost } from "@/lib/workflows/client/format";
import { Spinner, WfIcon } from "../icons";
import { invalidateDynamicOptions } from "@/lib/workflows/client/dynamic-options";

// The chat is a large part of the app: loaded only when a transcript is opened.
const SessionChatPanel = lazyComponent(() => import("@/components/SessionChatPanel").then((module) => module.SessionChatPanel));

export function AgentTranscript({ sessionIds, running }: { sessionIds: string[]; running: boolean }) {
  const { t } = useI18n();
  const [index, setIndex] = useState(0);
  const [child, setChild] = useState<{ id: string; label: string } | null>(null);
  const current = child?.id ?? sessionIds[Math.min(index, sessionIds.length - 1)];
  if (!current) return <p className="wf-muted wf-data-empty">{running ? <><Spinner size={14} /> {t("workflows.agent.starting")}</> : t("workflows.agent.noTranscript")}</p>;
  return (
    <div className="wf-transcript">
      <div className="wf-transcript-bar">
        {child ? (
          <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => setChild(null)}>
            <WfIcon name="back" size={14} /> {t("workflows.agent.backToAgent")}
          </button>
        ) : sessionIds.length > 1 ? (
          <span className="wf-row">
            <button type="button" className="wf-icon-btn" disabled={index === 0} aria-label={t("workflows.agent.previousItem")} onClick={() => setIndex((value) => Math.max(0, value - 1))}><WfIcon name="back" size={14} /></button>
            <span className="wf-data-meta">{t("workflows.agent.itemOf", { n: index + 1, total: sessionIds.length })}</span>
            <button type="button" className="wf-icon-btn" disabled={index >= sessionIds.length - 1} aria-label={t("workflows.agent.nextItem")} onClick={() => setIndex((value) => Math.min(sessionIds.length - 1, value + 1))}><WfIcon name="chevron" size={14} /></button>
          </span>
        ) : null}
        {child && <span className="wf-data-meta">{child.label}</span>}
        <span className="wf-spacer" />
        <a className="wf-link" href={`/?session=${encodeURIComponent(current)}`} target="_blank" rel="noreferrer"><WfIcon name="external" size={13} /> {t("workflows.agent.openInChat")}</a>
      </div>
      <div className="wf-transcript-chat">
        <SessionChatPanel key={current} sessionId={current} running={running && !child} onOpenSubagent={(id: string, label: string) => setChild({ id, label })} />
      </div>
    </div>
  );
}

/** Turns, tokens and cost over the agent's output items. */
export function agentCostLine(items: readonly Item[] | null | undefined, t: (key: string, params?: Record<string, string | number>) => string): string | null {
  if (!items?.length) return null;
  let turns = 0;
  let tokens = 0;
  let cost = 0;
  let known = true;
  for (const item of items) {
    const json = item.json as { turns?: number; tokens?: Record<string, number>; costUsd?: number | null };
    if (typeof json.turns !== "number") return null;
    turns += json.turns;
    tokens += Object.values(json.tokens ?? {}).reduce((sum, value) => sum + (Number(value) || 0), 0);
    if (typeof json.costUsd === "number") cost += json.costUsd;
    else known = false;
  }
  return t("workflows.agent.costLine", { turns, tokens: tokens.toLocaleString(), cost: known ? formatCost(cost) : "–" });
}

function connectedSubNode(workflow: WorkflowFile, agent: WorkflowNode, type: string, port: string): WorkflowNode | undefined {
  return workflow.nodes.find((candidate) => candidate.type === type
    && ((workflow.connections[candidate.name] as Record<string, ({ node: string }[] | null)[]> | undefined)?.[port] ?? []).some((targets) => targets?.some((target) => target.node === agent.name)));
}

const PRESET_TOOLS: Record<string, string[]> = {
  coding: ["read", "bash", "edit", "write"],
  default: ["read", "bash", "edit", "write"],
  full: ["read", "bash", "edit", "write", "grep", "find", "ls"],
  readOnly: ["read", "grep", "find", "ls"],
  "read-only": ["read", "grep", "find", "ls"],
  chatOnly: [],
  none: [],
};

/** The node's inline configuration as an agent profile (06 §2 "Als neues Agent-Profil speichern"). */
export function profileFromNode(workflow: WorkflowFile, node: WorkflowNode, name: string): Record<string, unknown> {
  const text = (value: unknown) => (typeof value === "string" && !value.startsWith("=") ? value.trim() : "");
  const toolsNode = connectedSubNode(workflow, node, "pi.tools", "ai_tools");
  const skillsNode = connectedSubNode(workflow, node, "pi.skills", "ai_skills");
  const mcpNode = connectedSubNode(workflow, node, "pi.mcp", "ai_mcp");
  const modelNode = connectedSubNode(workflow, node, "pi.model", "ai_model");
  const preset = toolsNode ? text(toolsNode.parameters.preset) || "coding" : text(node.parameters.tools) || "configured";
  const custom = toolsNode ? text(toolsNode.parameters.tools) : text(node.parameters.toolList);
  const tools = preset === "custom" ? custom.split(",").map((tool) => tool.trim()).filter(Boolean) : PRESET_TOOLS[preset] ?? ["read", "bash", "edit", "write", "grep", "find", "ls"];
  const skillsMode = skillsNode ? text(skillsNode.parameters.mode) || "all" : "all";
  const mode = text(node.parameters.systemPromptMode) || "profile";
  const maxTurns = Number((node.parameters.limits as Record<string, unknown> | undefined)?.maxTurns ?? 0);
  return {
    name,
    displayName: name,
    description: `${workflow.name} · ${node.name}`,
    systemPrompt: mode === "profile" ? "" : text(node.parameters.systemPrompt),
    promptMode: mode === "replace" ? "replace" : "append",
    tools,
    loadSkills: skillsMode !== "none",
    ...(skillsMode === "selected" ? { skills: text(skillsNode?.parameters.skills).split(",").map((skill) => skill.trim()).filter(Boolean) } : {}),
    loadExtensions: toolsNode ? text(toolsNode.parameters.extensions) !== "none" : preset !== "none",
    mcp: mcpNode ? "on" : "off",
    ...((text(modelNode?.parameters.model) || text(node.parameters.model)) ? { model: text(modelNode?.parameters.model) || text(node.parameters.model) } : {}),
    ...((text(modelNode?.parameters.thinking) || text(node.parameters.thinking)) ? { thinking: text(modelNode?.parameters.thinking) || text(node.parameters.thinking) } : {}),
    ...(maxTurns > 0 ? { maxTurns } : {}),
    inheritContext: false,
    runInBackground: false,
    enabled: true,
  };
}

export function SaveProfileDialog({ workflow, node, onClose, onSaved }: { workflow: WorkflowFile; node: WorkflowNode; onClose: () => void; onSaved: (name: string) => void }) {
  const { t } = useI18n();
  const suggested = useMemo(() => node.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "workflow-agent", [node.name]);
  const [name, setName] = useState(suggested);
  const [scope, setScope] = useState<"global" | "project">("global");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cwd = typeof node.parameters.cwd === "string" && !node.parameters.cwd.startsWith("=") ? node.parameters.cwd : "";
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const { profile } = await workflowApi.saveAgentProfile({ scope, ...(cwd ? { cwd } : {}), profile: profileFromNode(workflow, node, name.trim()) });
      invalidateDynamicOptions("agentProfiles");
      onSaved(profile.name);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="wf-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="wf-dialog" role="dialog" aria-modal="true" aria-label={t("workflows.agent.saveProfile")} onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}>
        <h2>{t("workflows.agent.saveProfile")}</h2>
        <label className="wf-field">
          <span className="wf-field-label">{t("workflows.agent.profileName")}</span>
          <input className="wf-input" value={name} autoFocus onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="wf-seg" role="radiogroup" aria-label={t("workflows.agent.profileScope")}>
          <button type="button" role="radio" aria-checked={scope === "global"} className={scope === "global" ? "is-on" : ""} onClick={() => setScope("global")}>{t("workflows.agent.scopeGlobal")}</button>
          <button type="button" role="radio" aria-checked={scope === "project"} className={scope === "project" ? "is-on" : ""} disabled={!cwd} onClick={() => setScope("project")}>{t("workflows.agent.scopeProject")}</button>
        </div>
        {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
        <div className="wf-row wf-dialog-actions">
          <button type="button" className="wf-btn" onClick={onClose}>{t("workflows.cancel")}</button>
          <button type="button" className="wf-btn wf-btn-primary" disabled={busy || !/^[a-z0-9][a-z0-9-_]*$/i.test(name.trim())} onClick={() => void save()}>{busy && <Spinner size={14} />} {t("workflows.save")}</button>
        </div>
      </div>
    </div>
  );
}
