// [agentic-fork] The Node Details View's OUTPUT column: the node's own output by output tab, the agent's
// transcript, Pin and pin editing, and the items' binary files.

import { itemsLabel, formatMs } from "@/lib/workflows/client/format";
import { formatBytes } from "@/lib/format-bytes";
import { lastRun } from "@/lib/workflows/client/ndv";
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { mainOutputs, outputLabel, resolveNodePorts } from "@/lib/workflows/client/ports";
import type { BinaryRef, Item } from "@/lib/workflows/types";
import { Spinner, WfIcon } from "../icons";
import { executionBinaryUrl, readExecutionBinaryStart } from "@/lib/workflows/client/api";
import { DataModeSwitch, ItemsView, type DataMode } from "./DataPanel";
import { AgentTranscript, agentCostLine } from "./AgentExtras";
import type { NodeDetailsViewProps } from "./NodeDetailsView";

const IMAGE_PREVIEW = /^image\/(png|jpeg|gif|webp)$/;
const TEXT_PREVIEW = /^(text\/|application\/(json|xml|x-ndjson|csv))/;
const TEXT_PREVIEW_CHARS = 2000;

/** An item's files (01 §3): name, type, size, view or download. */
function BinaryList({ items }: { items: readonly Item[] }) {
  const { t } = useI18n();
  const href = (ref: BinaryRef, download: boolean) => {
    if (ref.data !== undefined && !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(ref.id)) return `data:${ref.mimeType};base64,${ref.data}`;
    return executionBinaryUrl(ref.id, download);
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
    void readExecutionBinaryStart(ref.id, TEXT_PREVIEW_CHARS * 4)
      .then((body) => live && setText(body.slice(0, TEXT_PREVIEW_CHARS)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [isText, ref.data, ref.id]);
  if (IMAGE_PREVIEW.test(ref.mimeType)) {
    // eslint-disable-next-line @next/next/no-img-element -- run data, not a static asset
    return <img className="wf-binary-preview" src={url} alt={ref.fileName ?? ""} loading="lazy" />;
  }
  if (isText && text) return <pre className="wf-binary-preview wf-binary-text">{text}{ref.fileSize > TEXT_PREVIEW_CHARS ? "\n…" : ""}</pre>;
  return null;
}

/** What the OUTPUT column reads of the Node Details View's props. */
type OutputColumnProps = Pick<NodeDetailsViewProps, "node" | "description" | "runData" | "agentRuns" | "serverPorts" | "readOnly" | "workflow" | "onPin" | "liveSessions" | "running">;

export function OutputColumn({ node, description, runData, agentRuns, serverPorts, readOnly, workflow, onPin, liveSessions, running }: OutputColumnProps) {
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
