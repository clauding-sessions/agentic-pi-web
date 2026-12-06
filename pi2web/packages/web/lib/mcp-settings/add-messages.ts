// The add pane's words (components/mcp/McpAddServer.tsx): why Add waits and why the route refused the last Add.

import { displayMcpPath, revealHiddenCharacters } from "@/lib/mcp-settings/mcp-server-display";
import type { McpActionFailure } from "@/lib/api/mcp";
import type { Translate } from "@/lib/i18n/types";
import type { McpImportField } from "@pi2web/shared/mcp-import-types";
import { MCP_ADD_BREADTH_KEYS, mcpAddProjectBlockText, type McpAddSubmitBlock } from "@/lib/mcp-settings/add-target";
import { mcpSecretPathTakesVariable } from "@/lib/mcp-settings/add-fields";
import { mcpImportNoteText } from "@/lib/mcp-settings/add-notes";

/** Why Add waits, as the line its button points at. */
export function submitBlockText(block: McpAddSubmitBlock, t: Translate, fields: readonly McpImportField[] = []): string {
  switch (block.kind) {
    case "mcp-off":
      return t("mcp.reason.mcp-off");
    case "nothing":
      return t("mcp.add.blocked.nothing");
    case "name-invalid":
      return t("mcp.add.nameInvalid");
    case "name-taken":
      return t("mcp.add.nameTaken", { name: revealHiddenCharacters(block.name), path: block.path ? displayMcpPath(block.path) : "mcp.json" });
    case "fields":
      return t("mcp.add.blocked.fields", { fields: block.fields.map(revealHiddenCharacters).join(", ") });
    case "field-invalid":
      return t("mcp.add.blocked.fieldsInvalid", { fields: block.fields.map(revealHiddenCharacters).join(", ") });
    case "config-invalid":
      return mcpImportNoteText(block.note, t, fields);
    case "web-password":
      return t("mcp.add.blocked.web-password");
    case "scope":
      return mcpAddProjectBlockText(block.block, t, displayMcpPath);
  }
}

/**
 * Refusals the add pane words as an Add's, before the generic `mcp.reason.*`
 * words, which were written for switching, testing and connecting.
 */
export const MCP_ADD_REFUSAL_KEYS: Partial<Record<NonNullable<McpActionFailure["reason"]>, string>> = {
  "server-invalid": "mcp.add.refused.server-invalid",
  "web-password": "mcp.add.blocked.web-password",
};

/** Why the route refused the last Add, in the add pane's words where the reason has them. */
export function addFailureText(failure: McpActionFailure, t: Translate): string {
  if (failure.timedOut) return t("mcp.actionTimedOut");
  if (failure.reason === "trust-too-broad" && failure.breadth) {
    return t(MCP_ADD_BREADTH_KEYS[failure.breadth.kind], { path: displayMcpPath(failure.breadth.path) });
  }
  if (failure.reason === "secret-global-only" && failure.fields) {
    const fixed = !failure.fields.every(mcpSecretPathTakesVariable);
    return t(fixed ? "mcp.add.projectBlocked.secretFixed" : "mcp.add.projectBlocked.secret", { fields: failure.fields.join(", ") });
  }
  if (failure.reason === "name-taken" && failure.name) {
    return t("mcp.add.nameTaken", { name: revealHiddenCharacters(failure.name), path: failure.path ? displayMcpPath(failure.path) : "mcp.json" });
  }
  const addKey = failure.reason ? MCP_ADD_REFUSAL_KEYS[failure.reason] : undefined;
  // The SDK validator's words name the field, never a value.
  if (addKey) return t(addKey, { error: revealHiddenCharacters(failure.error) });
  if (failure.reason && failure.reason !== "internal") return t(`mcp.reason.${failure.reason}`);
  return revealHiddenCharacters(failure.error);
}
