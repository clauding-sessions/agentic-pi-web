"use client";

// [agentic-fork] Node Creator, the right panel (09-ui.md §4): search with focus on open, the trigger
// list for an empty workflow, otherwise categories. Arrows move, Enter adds, → opens a category,
// ← goes back.

import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import type { AgentCatalogEntry } from "@/lib/workflows/client/api";
import { CREATOR_CATEGORIES, categoryOf, scoreNodeType, searchNodeTypes, type CreatorCategory } from "@/lib/workflows/client/node-search";
import type { ConnectionType, Params } from "@/lib/workflows/types";
import { NodeTypeIcon, WfIcon } from "../icons";
import { safeColor } from "../canvas/CanvasNode";

export interface CreatorPreset {
  name: string;
  parameters: Params;
}

export interface NodeCreatorProps {
  types: readonly NodeTypeDescription[];
  /** "trigger": only triggers (empty workflow, "Add trigger"); "action": no triggers. */
  mode: "trigger" | "action" | "all";
  /** A sub-node port of an agent was clicked: only the sub-nodes that fit it (09 §4). */
  subnodePort?: ConnectionType;
  /** Agent profiles: entries under Agents (a Pi Agent with that profile) and on the Subagents port. */
  profiles?: readonly AgentCatalogEntry[];
  onPick: (type: NodeTypeDescription, preset?: CreatorPreset) => void;
  onClose: () => void;
}

type Row =
  | { kind: "category"; category: CreatorCategory; count: number }
  | { kind: "type"; type: NodeTypeDescription }
  | { kind: "profile"; profile: AgentCatalogEntry; type: NodeTypeDescription; parameter: "agentProfile" | "profile" };

function profileScore(query: string, profile: AgentCatalogEntry): number {
  const needle = query.trim().toLowerCase();
  if (!needle) return 1;
  const name = profile.displayName.toLowerCase();
  if (name.startsWith(needle)) return 90;
  if (name.includes(needle) || profile.name.toLowerCase().includes(needle)) return 70;
  return profile.description.toLowerCase().includes(needle) ? 35 : 0;
}

export function NodeCreator({ types, mode, subnodePort, profiles = [], onPick, onClose }: NodeCreatorProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CreatorCategory | null>(null);
  const [active, setActive] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => searchRef.current?.focus(), []);

  const agentType = types.find((type) => type.type === "pi.agent");
  const subagentType = types.find((type) => type.type === "pi.subagent");
  const subnodeTypes = useMemo(() => (subnodePort ? types.filter((type) => type.group.includes("subnode") && type.outputs[0]?.type === subnodePort) : []), [types, subnodePort]);
  const allowed = useMemo(() => types.filter((type) => {
    const cat = categoryOf(type);
    if (cat === null) return false;
    if (mode === "trigger") return cat === "trigger";
    if (mode === "action") return cat !== "trigger";
    return true;
  }), [types, mode]);

  const rows = useMemo<Row[]>(() => {
    const profileRows = (type: NodeTypeDescription | undefined, parameter: "agentProfile" | "profile"): Row[] => (type
      ? profiles
        .map((profile) => ({ profile, score: profileScore(query, profile) }))
        .filter((entry) => entry.score > 0)
        .sort((left, right) => right.score - left.score || left.profile.displayName.localeCompare(right.profile.displayName))
        .map(({ profile }) => ({ kind: "profile" as const, profile, type, parameter }))
      : []);
    if (subnodePort) {
      const typeRows: Row[] = (query.trim() ? searchNodeTypes(query, subnodeTypes, () => true) : subnodeTypes).map((type) => ({ kind: "type", type }));
      return subnodePort === "ai_subagent" ? [...profileRows(subagentType, "profile"), ...typeRows.filter((row) => row.kind !== "type" || row.type.type !== "pi.subagent")] : typeRows;
    }
    if (query.trim()) {
      const found: Row[] = searchNodeTypes(query, allowed, () => true).map((type) => ({ kind: "type", type }));
      if (mode === "trigger") return found;
      // Profiles rank with the node types they match.
      const withProfiles = [...profileRows(agentType, "agentProfile"), ...found];
      return withProfiles.sort((left, right) => {
        const score = (row: Row) => (row.kind === "profile" ? profileScore(query, row.profile) : row.kind === "type" ? scoreNodeType(query, row.type) : 0);
        return score(right) - score(left);
      });
    }
    if (mode === "trigger") return allowed.map((type) => ({ kind: "type", type }));
    if (category === "agent") return [...profileRows(agentType, "agentProfile"), ...allowed.filter((type) => categoryOf(type) === "agent").map((type) => ({ kind: "type" as const, type }))];
    if (category) return allowed.filter((type) => categoryOf(type) === category).map((type) => ({ kind: "type", type }));
    const triggers = allowed.filter((type) => categoryOf(type) === "trigger");
    const categories = CREATOR_CATEGORIES
      .map((entry) => ({ kind: "category" as const, category: entry, count: allowed.filter((type) => categoryOf(type) === entry).length }))
      .filter((entry) => entry.count > 0);
    return [...categories, ...(triggers.length && mode === "all" ? [{ kind: "category" as const, category: "trigger" as const, count: triggers.length }] : [])];
  }, [query, allowed, mode, category, profiles, subnodePort, subnodeTypes, agentType, subagentType]);

  useEffect(() => setActive(0), [query, category]);

  const choose = (row: Row | undefined) => {
    if (!row) return;
    if (row.kind === "category") setCategory(row.category);
    else if (row.kind === "profile") onPick(row.type, { name: row.profile.displayName, parameters: { [row.parameter]: row.profile.name } });
    else onPick(row.type);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(rows.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(rows[active]);
    } else if (event.key === "ArrowRight" && rows[active]?.kind === "category" && !query) {
      event.preventDefault();
      choose(rows[active]);
    } else if (event.key === "ArrowLeft" && category && !query) {
      event.preventDefault();
      setCategory(null);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (category && !query) setCategory(null);
      else onClose();
    }
  };

  const title = subnodePort ? t("workflows.creator.subnodeTitle") : mode === "trigger" ? t("workflows.creator.triggerTitle") : category ? t(`workflows.category.${category}`) : t("workflows.creator.title");

  return (
    <aside className="wf-panel wf-creator" aria-label={t("workflows.creator.title")} onKeyDown={onKeyDown}>
      <header className="wf-panel-head">
        {category && !query ? (
          <button type="button" className="wf-icon-btn" onClick={() => setCategory(null)} aria-label={t("workflows.back")}><WfIcon name="back" size={16} /></button>
        ) : null}
        <h2>{title}</h2>
        <span className="wf-spacer" />
        <button type="button" className="wf-icon-btn" onClick={onClose} aria-label={t("workflows.close")}><WfIcon name="x" size={16} /></button>
      </header>
      <div className="wf-search">
        <WfIcon name="search" size={14} />
        <input
          ref={searchRef}
          className="wf-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("workflows.creator.search")}
          aria-label={t("workflows.creator.search")}
          role="combobox"
          aria-expanded="true"
          aria-controls="wf-creator-list"
          aria-activedescendant={rows[active] ? `wf-creator-row-${active}` : undefined}
        />
      </div>
      <ul className="wf-creator-list" id="wf-creator-list" role="listbox">
        {rows.length === 0 && <li className="wf-muted wf-creator-empty">{t("workflows.creator.none")}</li>}
        {rows.map((row, index) => (
          <li
            key={row.kind === "category" ? `c-${row.category}` : row.kind === "profile" ? `p-${row.profile.name}` : row.type.type}
            id={`wf-creator-row-${index}`}
            role="option"
            aria-selected={index === active}
            className={`wf-creator-row${index === active ? " is-active" : ""}`}
            onMouseEnter={() => setActive(index)}
            onClick={() => choose(row)}
          >
            {row.kind === "profile" ? (
              <>
                <span className="wf-creator-icon wf-creator-profile" style={safeColor(row.profile.color) ? { color: safeColor(row.profile.color) } : undefined}><WfIcon name="bot" size={18} /></span>
                <span className="wf-creator-text">
                  <span className="wf-creator-name">{row.profile.displayName}</span>
                  <span className="wf-creator-desc">{[row.profile.description, row.profile.model].filter(Boolean).join(" · ")}</span>
                </span>
              </>
            ) : row.kind === "category" ? (
              <>
                <span className="wf-creator-icon"><WfIcon name={row.category === "agent" ? "bot" : row.category === "trigger" ? "bolt" : row.category === "flow" ? "split" : row.category === "transform" ? "pencil" : "box"} size={18} /></span>
                <span className="wf-creator-text">
                  <span className="wf-creator-name">{t(`workflows.category.${row.category}`)}</span>
                  <span className="wf-creator-desc">{t(`workflows.category.${row.category}.desc`)}</span>
                </span>
                <WfIcon name="chevron" size={14} className="wf-muted" />
              </>
            ) : (
              <>
                <span className="wf-creator-icon"><NodeTypeIcon icon={row.type.icon} size={18} /></span>
                <span className="wf-creator-text">
                  <span className="wf-creator-name">{row.type.displayName}</span>
                  <span className="wf-creator-desc">{row.type.description}</span>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </aside>
  );
}
