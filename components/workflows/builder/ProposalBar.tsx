"use client";

// [agentic-fork] The proposal's bar over the canvas (10-builder.md §4): the agent's summary, issues,
// Accept, Discard, and "Review one by one" with a tick per node and its parameters before and after.

import { useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { BuilderProposal } from "@/lib/workflows/client/api";
import type { WorkflowFile } from "@/lib/workflows/types";
import { Spinner, WfIcon } from "../icons";

interface ChangeRow {
  /** Proposal name for added and changed nodes, current name for removed ones. */
  name: string;
  kind: "added" | "changed" | "removed";
  detail?: string;
  before?: unknown;
  after?: unknown;
}

export function proposalRows(proposal: BuilderProposal, current: WorkflowFile): ChangeRow[] {
  const byId = new Map(current.nodes.map((node) => [node.id, node]));
  const proposed = new Map(proposal.workflow.nodes.map((node) => [node.name, node]));
  return [
    ...proposal.diff.added.map((name) => ({ name, kind: "added" as const, after: proposed.get(name)?.parameters })),
    ...proposal.diff.changed.map((change) => {
      const after = proposed.get(change.name);
      const before = after ? byId.get(after.id) : undefined;
      return {
        name: change.name,
        kind: "changed" as const,
        detail: [change.previousName ? `${change.previousName} →` : "", change.fields.join(", ")].filter(Boolean).join(" "),
        before: before?.parameters,
        after: after?.parameters,
      };
    }),
    ...proposal.diff.removed.map((name) => ({ name, kind: "removed" as const })),
  ];
}

export function ProposalBar({ proposal, current, busy, onAccept, onReject }: {
  proposal: BuilderProposal;
  current: WorkflowFile;
  busy: boolean;
  onAccept: (nodeNames?: string[]) => void;
  onReject: () => void;
}) {
  const { t } = useI18n();
  const rows = useMemo(() => proposalRows(proposal, current), [proposal, current]);
  const [review, setReview] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(rows.map((row) => row.name)));
  const [open, setOpen] = useState<string | null>(null);
  const errors = proposal.issues.filter((issue) => issue.severity === "error").length;
  const warnings = proposal.issues.length - errors;
  return (
    <div className={`wf-proposal${errors ? " has-errors" : ""}`} role="region" aria-label={t("workflows.builder.proposal")}>
      <div className="wf-proposal-head">
        <WfIcon name="sparkles" size={16} />
        <p className="wf-proposal-summary">{proposal.summary || t("workflows.builder.noSummary")}</p>
        {proposal.issues.length > 0 && (
          <span className={`wf-proposal-issues${errors ? " is-error" : ""}`} title={proposal.issues.map((issue) => (issue.nodeName ? `${issue.nodeName}: ${issue.message}` : issue.message)).join("\n")}>
            <WfIcon name="alert" size={13} /> {t("workflows.builder.issues", { errors, warnings })}
          </span>
        )}
        <span className="wf-spacer" />
        <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" aria-expanded={review} onClick={() => setReview((value) => !value)}>{t("workflows.builder.review")}</button>
        <button type="button" className="wf-btn wf-btn-sm" disabled={busy} onClick={onReject}>{t("workflows.builder.reject")}</button>
        <button type="button" className="wf-btn wf-btn-primary wf-btn-sm" disabled={busy || (review && chosen.size === 0)} onClick={() => onAccept(review && chosen.size < rows.length ? [...chosen] : undefined)}>
          {busy && <Spinner size={13} />} {review && chosen.size < rows.length ? t("workflows.builder.acceptSelected", { count: chosen.size }) : t("workflows.builder.accept")}
        </button>
      </div>
      {review && (
        <ul className="wf-proposal-list">
          {rows.length === 0 && <li className="wf-muted">{t("workflows.builder.onlyWorkflow")}</li>}
          {rows.map((row) => (
            <li key={`${row.kind}:${row.name}`}>
              <label className="wf-row">
                <input type="checkbox" checked={chosen.has(row.name)} onChange={(event) => setChosen((previous) => {
                  const next = new Set(previous);
                  if (event.target.checked) next.add(row.name);
                  else next.delete(row.name);
                  return next;
                })} />
                <span className={`wf-preview-badge is-${row.kind}`}>{t(`workflows.builder.badge.${row.kind}`)}</span>
                <span className="wf-proposal-name">{row.name}</span>
                {row.detail && <span className="wf-muted">{row.detail}</span>}
                {(row.before !== undefined || row.after !== undefined) && (
                  <button type="button" className="wf-link" aria-expanded={open === row.name} onClick={(event) => {
                    event.preventDefault();
                    setOpen((value) => (value === row.name ? null : row.name));
                  }}>{t("workflows.builder.parameters")}</button>
                )}
              </label>
              {open === row.name && (
                <div className="wf-proposal-compare">
                  {row.kind === "changed" && (
                    <div>
                      <span className="wf-field-label">{t("workflows.builder.before")}</span>
                      <pre>{JSON.stringify(row.before ?? {}, null, 2)}</pre>
                    </div>
                  )}
                  <div>
                    <span className="wf-field-label">{row.kind === "changed" ? t("workflows.builder.after") : t("workflows.ndv.parameters")}</span>
                    <pre>{JSON.stringify(row.after ?? {}, null, 2)}</pre>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The canvas during a preview: the proposal plus the nodes and connections it removes, where they were. */
export function previewWorkflow(proposal: BuilderProposal, current: WorkflowFile): { workflow: WorkflowFile; nodes: Map<string, "added" | "changed" | "removed">; edges: Set<string>; removedEdges: Set<string> } {
  const nodes = new Map<string, "added" | "changed" | "removed">();
  for (const name of proposal.diff.added) nodes.set(name, "added");
  for (const change of proposal.diff.changed) nodes.set(change.name, "changed");
  const taken = new Set(proposal.workflow.nodes.map((node) => node.name));
  const removed = current.nodes.filter((node) => proposal.diff.removed.includes(node.name) && !taken.has(node.name));
  for (const node of removed) nodes.set(node.name, "removed");
  // Removed connections stay drawn (struck through) between nodes the canvas still shows.
  const shown = new Set([...taken, ...removed.map((node) => node.name)]);
  const connections = structuredClone(proposal.workflow.connections ?? {});
  const removedEdges = new Set<string>();
  for (const edge of proposal.diff.removedEdges ?? []) {
    if (!shown.has(edge.source) || !shown.has(edge.target)) continue;
    const byType = (connections[edge.source] ??= {});
    const outputs = (byType[edge.type] ??= []);
    while (outputs.length <= edge.sourceIndex) outputs.push([]);
    const list = (outputs[edge.sourceIndex] ??= []);
    if (!list.some((target) => target.node === edge.target && target.index === edge.targetIndex)) list.push({ node: edge.target, type: edge.type, index: edge.targetIndex });
    removedEdges.add(`${edge.source}>${edge.target}`);
  }
  return {
    workflow: { ...proposal.workflow, nodes: [...proposal.workflow.nodes, ...removed], connections },
    nodes,
    edges: new Set(proposal.diff.addedEdges.map((edge) => `${edge.source}>${edge.target}`)),
    removedEdges,
  };
}
