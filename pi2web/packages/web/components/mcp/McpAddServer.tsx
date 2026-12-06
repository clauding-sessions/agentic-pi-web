import { useId, useMemo } from "react";
import type { McpResponse } from "@pi2web/shared/mcp-api-responses";
import { useI18n } from "@/hooks/useI18n";
import { displayMcpPath, mcpFieldLabel, mcpVariableChips, revealHiddenCharacters } from "@/lib/mcp-settings/mcp-server-display";
import { ConfigAddSourcePanel, type ConfigAddSourceCatalog } from "@/components/settings-ui/ConfigAddSource";
import { ConfigButton } from "@/components/settings-ui/ConfigControls";
import { ConfigDetailGrid, ConfigDetailGridRow, ConfigField, ConfigSectionTitle } from "@/components/SettingsUi";
import { ConfigSaveTarget } from "@/components/settings-ui/ConfigScope";
import { type McpAddActionRequest, mcpAddAnalysis, mcpAddProjectBlockText, mcpAddRequest } from "@/lib/mcp-settings/add-target";
import { type McpAddDraft, mcpAddDraftWithPaste, mcpAddOffersRawPi } from "@/lib/mcp-settings/add-draft";
import { mcpFieldSuggestedVariableName, mcpSuggestedVariableName } from "@/lib/mcp-settings/add-fields";
import { MCP_ADD_EXAMPLES, MCP_IMPORT_SOURCE_KEYS } from "@/lib/mcp-settings/add-notes";
import type { McpActionFailure } from "@/lib/api/mcp";
import { scopeLabel } from "@/lib/settings/settings-ui";
import { addFailureText, submitBlockText } from "@/lib/mcp-settings/add-messages";
import {
  McpAddFieldInput,
  McpAddNames,
  McpAddSecretInput,
  McpImportNotes,
  NAME_NOTE_CODES,
  storedValue,
} from "./McpAddFields";

/** MCP server catalogs to browse, linked at the right of the pane's title. */
const MCP_CATALOGS: readonly ConfigAddSourceCatalog[] = [
  { href: "https://glama.ai/mcp/servers", label: "glama.ai" },
  { href: "https://smithery.ai/servers", label: "smithery.ai" },
  { href: "https://mcp.so/", label: "mcp.so" },
  { href: "https://registry.modelcontextprotocol.io/", label: "MCP Registry" },
  { href: "https://github.com/mcp", label: "github.com/mcp" },
];

/**
 * Settings › MCP's add pane: one paste box for a URL, a command line,
 * `pi | claude | codex | gemini mcp add …`, another client's JSON or an
 * install link, read in the browser by the importer the route parses it with
 * again (`@pi2web/shared/mcp-import`). Under the title, where it is saved: the scope,
 * whose Project option says why it is unavailable, and the file. Before Add it
 * shows what would be written: the masked command line or URL, env and header
 * names, the values that run a shell command and the host variables it reads,
 * what the importer changed or dropped, the values to fill in, and the name.
 * A fresh folder is trusted in the same step, and the button says so. The box
 * never takes focus on a touch screen, and only its button or Cmd/Ctrl+Enter
 * adds; the panel tests the server once that explicit Add has written it.
 */
export function McpAddServer({
  data,
  cwd,
  draft,
  busy,
  controlsBusy,
  failure,
  onDraftChange,
  onSubmit,
  onTrustProject,
}: {
  data: McpResponse;
  cwd: string | null;
  draft: McpAddDraft;
  /** The Add request is on its way. */
  busy: boolean;
  /** Another change, a save or a load is on its way. */
  controlsBusy: boolean;
  /** Why the route refused the last Add. */
  failure: McpActionFailure | null;
  onDraftChange: (draft: McpAddDraft) => void;
  onSubmit: (request: McpAddActionRequest) => void;
  /** Opens the trust dialog, for a project that needs a trust decision first. */
  onTrustProject?: () => void;
}) {
  const { t } = useI18n();
  const blockId = useId();
  const nameId = useId();
  const analysis = useMemo(() => mcpAddAnalysis(draft, data, cwd), [draft, data, cwd]);
  const offersRawPi = useMemo(() => mcpAddOffersRawPi(draft.text), [draft.text]);
  const { parsed, server, preview, projectBlock, submitBlock } = analysis;
  // The paste's secrets that can be read from a variable have their own rows below, which say it.
  const allNotes = server ? [...server.notes, ...parsed.notes].filter((note) => (
    note.code !== "literal-secret" || !analysis.pasteSecrets.includes(String(note.params?.field))
  )) : [];
  // The name's notes go under its box, and only while it holds the importer's name: once edited,
  // they would describe a name no longer there.
  const nameEdited = draft.name !== undefined && draft.name !== server?.name;
  const nameNotes = nameEdited ? [] : allNotes.filter((note) => NAME_NOTE_CODES.has(note.code));
  const notes = allNotes.filter((note) => !NAME_NOTE_CODES.has(note.code));
  const canSubmit = !busy && !controlsBusy && submitBlock === undefined;
  const submit = () => {
    if (canSubmit) onSubmit(mcpAddRequest(draft, analysis));
  };
  const change = (patch: Partial<McpAddDraft>) => onDraftChange({ ...draft, ...patch });
  const targetFile = data.files.find((file) => file.scope === analysis.scope)?.path
    ?? (analysis.scope === "project" && cwd ? `${cwd.replace(/[\\/]+$/, "")}/.pi/mcp.json` : "mcp.json");
  // Why Add waits, under it. Project picked, then blocked (a secret typed since) is said here too:
  // the switch at the top explains only a disabled option, and the way out is often in the fields above Add.
  const ownBlockLine = submitBlock && (draft.text.trim() !== "" || submitBlock.kind === "mcp-off")
    ? submitBlockText(submitBlock, t, server?.fields)
    : undefined;
  const trustable = projectBlock?.kind === "project-untrusted" && projectBlock.trustable && onTrustProject;
  // The preview leaves out what is not set: no working directory, no env or header names.
  const names = preview ? (preview.transport === "http" ? preview.headerNames : preview.envNames) : [];

  return (
    <ConfigAddSourcePanel
      title={t("mcp.add.title")}
      catalogs={MCP_CATALOGS}
      target={
        <ConfigSaveTarget
          value={analysis.scope}
          label={t("config.saveTo")}
          options={[
            { value: "global", label: scopeLabel("global", t) },
            { value: "project", label: scopeLabel("project", t), disabled: projectBlock !== undefined && analysis.scope !== "project" },
          ]}
          path={displayMcpPath(targetFile)}
          disabledReason={projectBlock ? mcpAddProjectBlockText(projectBlock, t, displayMcpPath) : null}
          onChange={(scope) => change({ scope })}
        >
          {trustable && (
            <span className="mcp-config-line">
              <ConfigButton size="small" onClick={onTrustProject}>{t("mcp.trust.trustButton")}</ConfigButton>
            </span>
          )}
          {analysis.trustFolder && analysis.projectMode.kind === "trust-and-write" && (
            <p className="mcp-config-line is-warning">{t("mcp.add.trustExplain", { path: displayMcpPath(analysis.projectMode.folder) })}</p>
          )}
        </ConfigSaveTarget>
      }
      inputLabel={t("mcp.add.inputLabel")}
      inputId="mcp-add-source"
      placeholder={t("mcp.add.placeholder")}
      value={draft.text}
      canSubmit={canSubmit}
      onValueChange={(text) => onDraftChange(mcpAddDraftWithPaste(draft, { text }))}
      onSubmit={submit}
      examplesLabel={t("mcp.add.examples")}
      // Every format the importer reads, each with an example, only while the box is empty: clicking one replaces the paste.
      examples={draft.text.trim() === "" ? MCP_ADD_EXAMPLES.map(({ source, text }) => ({ label: t(MCP_IMPORT_SOURCE_KEYS[source]), value: text })) : []}
      multiline
    >
      {offersRawPi && (
        <label className="mcp-add-toggle">
          <input type="checkbox" checked={draft.rawPi} onChange={(event) => onDraftChange(mcpAddDraftWithPaste(draft, { rawPi: event.target.checked }))} />
          <span className="mcp-config-lines">
            <span className="mcp-config-line">{t("mcp.add.rawPi")}</span>
            {draft.rawPi && <span className="mcp-config-line is-dim">{t("mcp.add.rawPiOn")}</span>}
          </span>
        </label>
      )}

      {!parsed.ok && draft.text.trim() !== "" && <McpImportNotes notes={parsed.notes} />}

      {parsed.ok && parsed.servers.length > 1 && (
        <ConfigField label={t("mcp.add.serverLabel")}>
          <select
            className="mcp-add-input"
            aria-label={t("mcp.add.serverLabel")}
            value={String(parsed.servers.indexOf(server ?? parsed.servers[0]))}
            onChange={(event) => change({ server: Number(event.target.value), name: undefined, values: {}, references: {}, secretReferences: {} })}
          >
            {parsed.servers.map((item, index) => (
              <option key={`${index}\0${item.name}`} value={index}>{revealHiddenCharacters(item.name)}</option>
            ))}
          </select>
          <span className="mcp-config-line is-dim">{t("mcp.add.serverCount", { count: parsed.servers.length })}</span>
        </ConfigField>
      )}

      {/* What the server is called comes first: it is its key in mcp.json and its row in the list. */}
      {server && (
        <>
          <ConfigField label={t("config.name")}>
            <input
              id={nameId}
              className="mcp-add-input"
              aria-label={t("config.name")}
              value={analysis.name}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(event) => change({ name: event.target.value })}
            />
          </ConfigField>
          <McpImportNotes notes={nameNotes} fields={server.fields} />
          {submitBlock?.kind === "name-taken" && (
            <span className="mcp-config-line">
              <ConfigButton size="small" onClick={() => change({ name: submitBlock.suggestedName })}>
                {t("mcp.add.useName", { name: revealHiddenCharacters(submitBlock.suggestedName) })}
              </ConfigButton>
            </span>
          )}
        </>
      )}

      {server && preview && (
        <>
          <ConfigSectionTitle>{t("mcp.add.preview")}</ConfigSectionTitle>
          <ConfigDetailGrid>
            <ConfigDetailGridRow label={t("mcp.add.readAs")}>{t(MCP_IMPORT_SOURCE_KEYS[preview.source])}</ConfigDetailGridRow>
            <ConfigDetailGridRow label={t("mcp.detail.transport")}>{t(`mcp.transport.${preview.transport}`)}</ConfigDetailGridRow>
            <ConfigDetailGridRow label={preview.transport === "http" ? t("mcp.detail.url") : t("mcp.detail.command")} tone="plain" mono>
              {preview.target}
            </ConfigDetailGridRow>
            {preview.transport === "stdio" && preview.cwd !== undefined && (
              <ConfigDetailGridRow label={t("mcp.detail.cwd")} mono>{preview.cwd}</ConfigDetailGridRow>
            )}
            {names.length > 0 && (
              <ConfigDetailGridRow label={preview.transport === "http" ? t("mcp.detail.headers") : t("mcp.detail.env")}>
                <McpAddNames names={names} />
              </ConfigDetailGridRow>
            )}
            {preview.commandFields.length > 0 && (
              <ConfigDetailGridRow label={t("mcp.detail.shellCommands")} tone="plain">
                <span className="mcp-config-lines">
                  <span className="mcp-config-line is-warning">{t("mcp.server.commandFields")}</span>
                  <span className="mcp-config-chips">
                    {preview.commandFields.map((field) => {
                      const label = mcpFieldLabel(field);
                      return <code key={`${field.kind}\0${field.name ?? ""}`} className="mcp-config-chip">{t(label.key, label.params)}</code>;
                    })}
                  </span>
                </span>
              </ConfigDetailGridRow>
            )}
            {preview.variableReferences.length > 0 && (
              <ConfigDetailGridRow label={t("mcp.detail.variables")} tone="plain">
                <span className="mcp-config-lines">
                  <span className="mcp-config-line is-warning">
                    {t(preview.transport === "http" ? "mcp.server.sendsVariables" : "mcp.server.passesVariables")}
                  </span>
                  <span className="mcp-config-chips">
                    {mcpVariableChips(preview.variableReferences).map(({ variable, field }) => {
                      const label = mcpFieldLabel(field);
                      return (
                        <code key={`${variable}\0${field.kind}\0${field.name ?? ""}`} className="mcp-config-chip">
                          {t("mcp.server.variableIn", { variable: revealHiddenCharacters(variable), field: t(label.key, label.params) })}
                        </code>
                      );
                    })}
                  </span>
                </span>
              </ConfigDetailGridRow>
            )}
          </ConfigDetailGrid>
          <div className="mcp-config-lines">
            {preview.unfilled && <span className="mcp-config-line is-dim">{t("mcp.add.previewUnfilled")}</span>}
            {preview.masked && <span className="mcp-config-line is-dim">{t("mcp.server.masked")}</span>}
          </div>
          <McpImportNotes notes={notes} fields={server.fields} />

          {server.fields.length > 0 && (
            <>
              <ConfigSectionTitle>{t("mcp.add.fields")}</ConfigSectionTitle>
              {server.fields.map((field) => (
                <McpAddFieldInput
                  key={field.id}
                  field={field}
                  fields={server.fields}
                  draft={draft}
                  suggestedName={mcpFieldSuggestedVariableName(field, analysis.name)}
                  problem={analysis.fieldProblems[field.id]}
                  onDraftChange={onDraftChange}
                />
              ))}
            </>
          )}

          {analysis.pasteSecrets.length > 0 && (
            <>
              <ConfigSectionTitle>{t("mcp.add.secrets")}</ConfigSectionTitle>
              {analysis.pasteSecrets.map((label) => (
                <McpAddSecretInput
                  key={label}
                  label={label}
                  draft={draft}
                  suggestedName={mcpSuggestedVariableName(label, analysis.name)}
                  stored={analysis.fill?.ok ? storedValue(analysis.fill.config, label) : undefined}
                  problem={analysis.fieldProblems[label]}
                  onDraftChange={onDraftChange}
                />
              ))}
            </>
          )}
        </>
      )}

      <ConfigButton
        variant="primary"
        className="is-pushed-right"
        disabled={!canSubmit}
        aria-busy={busy || undefined}
        aria-describedby={ownBlockLine ? blockId : undefined}
        onClick={submit}
      >
        {busy ? t("mcp.add.adding") : analysis.trustFolder ? t("mcp.add.buttonTrust") : t("mcp.add.button")}
      </ConfigButton>
      {ownBlockLine && (
        <p id={blockId} className={`mcp-config-line ${submitBlock?.kind === "scope" ? "is-warning" : "is-dim"}`}>{ownBlockLine}</p>
      )}
      {server && !submitBlock && <p className="mcp-config-line is-dim">{t("mcp.add.afterAdd")}</p>}

      {failure && (
        <div role="alert" className="mcp-add-failure">
          <span className="mcp-config-line is-error">{t("mcp.add.failed")} {addFailureText(failure, t)}</span>
          {failure.trustKept && (
            <span className="mcp-config-line is-warning">
              {t("mcp.add.trustKept", { folder: displayMcpPath(failure.trust?.decisionPath ?? cwd ?? "") })}
            </span>
          )}
          {failure.notes && failure.notes.length > 0 && <McpImportNotes notes={failure.notes} fields={server?.fields} />}
          {failure.reason === "name-taken" && failure.suggestedName && submitBlock?.kind !== "name-taken" && (
            <span className="mcp-config-line">
              <ConfigButton size="small" onClick={() => change({ name: failure.suggestedName })}>
                {t("mcp.add.useName", { name: revealHiddenCharacters(failure.suggestedName) })}
              </ConfigButton>
            </span>
          )}
          {failure.reason === "host-env-confirm" && failure.names && failure.names.length > 0 && (
            <>
              <span className="mcp-config-line is-warning">
                {t("mcp.add.hostEnv.body", { names: failure.names.map(revealHiddenCharacters).join(", ") })}
              </span>
              <span className="mcp-config-line">
                <ConfigButton
                  variant="danger"
                  size="small"
                  disabled={busy || controlsBusy || submitBlock !== undefined}
                  onClick={() => onSubmit(mcpAddRequest(draft, analysis, failure.names))}
                >
                  {t("mcp.add.hostEnv.confirm")}
                </ConfigButton>
              </span>
            </>
          )}
        </div>
      )}
    </ConfigAddSourcePanel>
  );
}
