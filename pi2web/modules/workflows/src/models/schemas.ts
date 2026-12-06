// Request schemas of /api/workflows. A workflow itself is only checked as a
// JSON object here: the store checks its structure (Zod, schema.ts of the
// engine) and answers `validation_failed` with the issues the editor shows.
import { z } from "zod";
import { THINKING_LEVELS } from "@pi2web/pi-config";

const Text = (max: number) => z.string().max(max);
const Path = z.string().trim().min(1).max(4096);
const Json = z.record(z.string(), z.unknown());
const VersionId = Text(128);
const Names = z.array(Text(200)).max(64);

export const ListQuery = z.object({
  q: Text(200).optional(),
  tag: Text(200).optional(),
  active: z.enum(["true", "false"]).optional().catch(undefined),
  scope: z.enum(["global", "project"]).optional().catch(undefined),
  project: Text(4096).optional(),
  sort: Text(20).optional(),
});

export const CreateBody = z.object({
  name: Text(512).optional(),
  workflow: Json.optional(),
  scope: z.enum(["global", "project"]).optional(),
  projectCwd: Text(4096).optional(),
  source: Text(20).optional(),
});

export const SaveBody = z.object({
  workflow: Json,
  versionId: VersionId,
  source: z.enum(["editor", "autosave", "builder", "restore"]).optional().catch(undefined),
});

/** `versionId` is the current one, as in a save (409 version_conflict otherwise). */
export const RestoreBody = z.object({ versionId: VersionId });

export const PatchBody = z.object({
  versionId: VersionId,
  name: Text(512).optional(),
  tags: z.array(z.unknown()).max(200).optional(),
  settings: Json.optional(),
});

export const DuplicateBody = z.object({ name: Text(512).optional() });

export const ActivateBody = z.object({ active: z.boolean(), cancelRunning: z.boolean().optional() });

export const TestWebhookBody = z.object({ nodeName: Text(256).min(1), workflow: Json.optional() });

export const RunBody = z.object({
  workflow: Json.optional(),
  triggerNode: Text(256).optional(),
  destinationNode: Text(256).optional(),
  previousExecutionId: Text(64).optional(),
  pinData: z.record(z.string(), z.array(z.unknown())).optional(),
  startItems: z.array(z.unknown()).max(10_000).optional(),
});

export const DeleteQuery = z.object({ keepExecutions: z.string().max(4).optional() });
export const LimitQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).optional().catch(undefined) });
export const ExportQuery = z.object({ format: z.enum(["n8n", "pi"]).default("n8n") });

export const ProjectBody = z.object({ cwd: Path, trust: z.boolean().optional() });
export const ForgetProjectBody = z.object({ cwd: Path });

export const ExecutionsQuery = z.object({
  workflowId: Text(64).optional(),
  status: Text(200).optional(),
  mode: Text(200).optional(),
  from: Text(64).optional(),
  to: Text(64).optional(),
  customKey: Text(256).optional(),
  customValue: Text(1024).optional(),
  cursor: Text(256).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional().catch(undefined),
});

export const IdsBody = z.object({ ids: z.array(Text(64)).max(10_000) });
export const IncludeDataQuery = z.object({ includeData: z.string().max(4).optional() });
export const RetryBody = z.object({ useCurrentWorkflow: z.boolean().optional() });
export const ResumeBody = z.object({ data: Json.optional() });
export const DownloadQuery = z.object({ download: z.string().max(4).optional() });
export const EventsQuery = z.object({ executionId: Text(64).optional(), workflowId: Text(64).optional() });

export const ValidateBody = z.object({ workflow: z.unknown(), forActivation: z.boolean().optional() });

export const PreviewBody = z.object({
  workflow: Json,
  nodeName: Text(256),
  expression: Text(64 * 1024),
  itemIndex: z.number().int().min(0).max(1_000_000).optional(),
  runData: Json.optional(),
});

export const NodeOptionsBody = z.object({
  method: Text(64),
  nodeType: Text(256).optional(),
  parameters: z.unknown().optional(),
  cwd: Text(4096).optional(),
});

export const AgentsQuery = z.object({ cwd: Text(4096).optional() });

/** "Save as agent profile": what the node holds, the rest from the defaults (Pi Web's agents route). */
export const ProfileDraft = z.object({
  name: Text(128).trim().min(1),
  displayName: Text(200).optional(),
  description: Text(2_000).optional(),
  systemPrompt: Text(60_000).optional(),
  tools: Names.optional(),
  extensionTools: Names.optional(),
  disallowedExtensionTools: Names.optional(),
  skills: Names.optional(),
  extensions: Names.optional(),
  loadSkills: z.boolean().optional(),
  loadExtensions: z.boolean().optional(),
  codemode: z.enum(["inherit", "on", "off"]).optional(),
  mcp: z.enum(["on", "off"]).optional(),
  model: Text(300).optional(),
  thinking: z.enum(THINKING_LEVELS).optional(),
  maxTurns: z.number().int().min(0).max(10_000).optional(),
  inheritContext: z.boolean().optional(),
  runInBackground: z.boolean().optional(),
  promptMode: z.enum(["replace", "append"]).optional(),
  color: Text(40).optional(),
  isolation: z.enum(["worktree", "off"]).optional(),
  persistSession: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

export const SaveProfileBody = z.object({
  scope: z.enum(["global", "project"]).optional(),
  cwd: Text(4096).optional(),
  profile: ProfileDraft,
});

export const CredentialsQuery = z.object({ type: Text(256).optional() });
export const CreateCredentialBody = z.object({ name: z.unknown(), type: z.unknown(), data: z.unknown() });
export const UpdateCredentialBody = z.object({ name: z.unknown().optional(), data: z.unknown().optional() });
export const ForceQuery = z.object({ force: z.string().max(4).optional() });

export const VariablesBody = z.object({
  items: z.array(z.object({ key: z.unknown().optional(), value: z.unknown().optional() }).loose()).max(1_000),
});

export const BackupBody = z.object({ target: Path, binary: z.boolean().optional() });

export const AuditQuery = z.object({
  action: Text(64).optional(),
  workflowId: Text(64).optional(),
  before: z.coerce.number().int().positive().optional().catch(undefined),
  limit: z.coerce.number().int().positive().max(1_000).optional().catch(undefined),
});

export const InsightsQuery = z.object({
  from: Text(64).optional(),
  to: Text(64).optional(),
  workflowId: Text(64).optional(),
  tests: z.string().max(4).optional(),
});

export const ImportBody = z.object({ workflow: z.unknown() });
export const TemplateBody = z.object({ name: Text(512).optional() });
export const DatasetBody = z.object({ rows: z.unknown() });

export const BuilderMessageBody = z.object({
  message: z.string().trim().min(1).max(200_000),
  provider: Text(200).optional(),
  modelId: Text(300).optional(),
  thinkingLevel: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).optional(),
});
export const ProposalActionBody = z.object({
  action: z.enum(["accept", "reject"]),
  versionId: VersionId.optional(),
  nodeNames: z.array(Text(200)).max(1_000).optional(),
});
export const DraftBody = z.object({ workflow: Json });
