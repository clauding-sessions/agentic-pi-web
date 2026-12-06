// The trust dialog's list of what a project's `.pi/mcp.json` would connect once trusted: each server with its
// target, the fields and variables it reads, overrides, and the file's problems.

import { useI18n } from "@/hooks/useI18n";
import type { McpConfigFieldRef, McpConfigFileInfo, McpOverrideKey, McpServerInfo } from "@pi2web/shared/mcp-api-types";
import {
  mcpFieldLabel,
  mcpFileProblemDetail,
  mcpOverrideNotice,
  mcpServerHasHiddenCharacters,
  mcpServerTarget,
  mcpVariableChips,
  mcpVariableReferencesKey,
  revealHiddenCharacters,
} from "@/lib/mcp-settings/mcp-server-display";
import type { ProjectTrustMcpListing } from "@/lib/sessions/project-trust-listing";
export const STATUS_ID = "project-trust-mcp-status";

/** The trust dialog's list of the project's MCP servers; exported for tests. */
export function ProjectTrustMcpSection({ listing }: { listing: ProjectTrustMcpListing }) {
  const { t } = useI18n();
  if (listing.state === "loading") {
    return <p id={STATUS_ID} role="status" className="project-trust-mcp-status">{t("trust.mcp.loading")}</p>;
  }
  if (listing.state === "failed" || listing.listing.mcpError !== undefined || !listing.listing.mcpFile) {
    let detail: string | undefined;
    if (listing.state === "failed") {
      // An internal failure has nothing to translate: its diagnostic is the reason.
      detail = listing.reason && listing.reason !== "internal" ? t(`mcp.reason.${listing.reason}`) : listing.error;
    } else {
      detail = listing.listing.mcpError;
    }
    const timedOut = listing.state === "failed" && listing.timedOut;
    return (
      <div className="project-trust-mcp-failed">
        <p className="project-trust-mcp-line is-warning">{t(timedOut ? "trust.mcp.timedOut" : "trust.mcp.loadFailed")}</p>
        {detail && <code className="project-trust-mcp-detail">{revealHiddenCharacters(detail)}</code>}
      </div>
    );
  }

  const { mcpFile: file, mcpServers: servers } = listing.listing;
  // No file and nothing wrong with one: there is nothing about MCP to say.
  if (!file.exists && file.problems.length === 0) return null;
  return (
    <section className="project-trust-mcp" aria-labelledby="project-trust-mcp-title">
      <div id="project-trust-mcp-title" className="project-trust-mcp-title">{t("trust.mcp.title")}</div>
      {servers.length > 0 && <p className="project-trust-mcp-intro">{t("trust.mcp.intro")}</p>}
      <McpFileProblems file={file} />
      {servers.length === 0 && file.problems.length === 0 && (
        <p className="project-trust-mcp-line">{t("trust.mcp.none")}</p>
      )}
      {servers.some((server) => !server.validated) && (
        <p className="project-trust-mcp-line">{t("trust.mcp.unchecked")}</p>
      )}
      {servers.length > 0 && (
        <ul className="project-trust-mcp-list">
          {servers.map((server) => <McpServerItem key={server.name} server={server} />)}
        </ul>
      )}
    </section>
  );
}

function McpFileProblems({ file }: { file: McpConfigFileInfo }) {
  const { t } = useI18n();
  return (
    <>
      {file.problems.map((problem) => {
        const detail = mcpFileProblemDetail(problem, file.realPath);
        return (
          <div key={problem.reason} className="project-trust-mcp-problem">
            <p className="project-trust-mcp-line is-warning">{t(`mcp.fileProblem.${problem.reason}`)}</p>
            {detail && <code className="project-trust-mcp-detail">{detail}</code>}
          </div>
        );
      })}
    </>
  );
}

function McpFieldChips({ fields }: { fields: McpConfigFieldRef[] }) {
  const { t } = useI18n();
  return (
    <>
      {fields.map((field) => {
        const label = mcpFieldLabel(field);
        return (
          <code key={`${field.kind}\0${field.name ?? ""}`} className="project-trust-mcp-chip">
            {t(label.key, label.params)}
          </code>
        );
      })}
    </>
  );
}

function McpVariableChips({ server }: { server: McpServerInfo }) {
  const { t } = useI18n();
  return (
    <>
      {mcpVariableChips(server.variableReferences).map(({ variable, field }) => {
        const label = mcpFieldLabel(field);
        return (
          <code key={`${variable}\0${field.kind}\0${field.name ?? ""}`} className="project-trust-mcp-chip">
            {t("mcp.server.variableIn", { variable, field: t(label.key, label.params) })}
          </code>
        );
      })}
    </>
  );
}

function McpServerItem({ server }: { server: McpServerInfo }) {
  const { t } = useI18n();
  const overrideText = (keys: McpOverrideKey[]) => {
    const notice = mcpOverrideNotice(keys);
    return t(notice.key, notice.params);
  };
  const target = mcpServerTarget(server);
  // A refused entry never connects, so nothing in it runs or is sent.
  const connects = server.invalidError === undefined;
  return (
    <li className="project-trust-mcp-server">
      <div className="project-trust-mcp-server-head">
        <span className="project-trust-mcp-server-name">{revealHiddenCharacters(server.name)}</span>
        {server.transport && <span className="project-trust-mcp-tag">{t(`mcp.transport.${server.transport}`)}</span>}
      </div>
      {target !== undefined && <code className="project-trust-mcp-target">{target}</code>}
      {server.cwd !== undefined && (
        <p className="project-trust-mcp-line">{t("trust.mcp.cwd", { path: revealHiddenCharacters(server.cwd) })}</p>
      )}
      {mcpServerHasHiddenCharacters(server) && (
        <p className="project-trust-mcp-line is-warning">{t("mcp.server.hiddenCharacters")}</p>
      )}
      {server.invalidError !== undefined && (
        <p className="project-trust-mcp-line is-warning">
          {t("mcp.server.invalid")} <code className="project-trust-mcp-chip">{revealHiddenCharacters(server.invalidError)}</code>
        </p>
      )}
      {server.webPasswordField && (
        <p className="project-trust-mcp-line is-warning">
          {t("mcp.server.webPassword")} <McpFieldChips fields={[server.webPasswordField]} />
        </p>
      )}
      {!server.enabled && <p className="project-trust-mcp-line">{t("mcp.server.disabled")}</p>}
      {connects && server.commandFields.length > 0 && (
        <p className="project-trust-mcp-line is-warning">
          {t("mcp.server.commandFields")} <McpFieldChips fields={server.commandFields} />
        </p>
      )}
      {connects && server.variableReferences.length > 0 && (
        <p className="project-trust-mcp-line is-warning">
          {t(mcpVariableReferencesKey(server))} <McpVariableChips server={server} />
        </p>
      )}
      {server.replacesGlobal && <p className="project-trust-mcp-line is-warning">{t("mcp.server.replacesGlobal")}</p>}
      {server.override && <p className="project-trust-mcp-line is-warning">{overrideText(server.override.keys)}</p>}
      {server.masked && <p className="project-trust-mcp-line is-dim">{t("mcp.server.masked")}</p>}
    </li>
  );
}
