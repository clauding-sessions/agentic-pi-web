// @pi2web/workflows: the n8n-style workflow engine. It knows nothing of pi or of an HTTP
// framework: the server fills in a WorkflowHost (folders, trust, profiles, sessions, push) and an
// AgentSessionDriver (agent nodes), and mounts the framework-free Request → Response handlers.

export { createWorkflowService, workflowHealthStatus, type WorkflowService, type WorkflowServiceOptions, type WorkflowServiceStatus } from "./service.ts";
export { registerWorkflowHost, workflowHost, type AgentProfileSummary, type DiscoveredPlugin, type RemoteAgentHost, type SessionActions, type WorkflowHost, type WorkflowNotification } from "./host.ts";
export { getAgentSessionDriver, setAgentSessionDriver, type AgentEventLike, type AgentSessionDriver, type AgentSessionLike, type CreateAgentSessionInput, type PersistentSessionRecord, type SessionUsage } from "./agent/session.ts";
export { WorkflowError, publicNodeError, toNodeError } from "./errors.ts";
export { handleWebhook } from "./triggers/webhook-router.ts";
export { handleFormWaiting, handleHostedForm } from "./hosted/routes.ts";
export { handleHostedChat } from "./hosted/chat-routes.ts";
export { handleResumeWebhook } from "./engine/resume-route.ts";
export { backupWorkflows, type BackupManifest } from "./backup.ts";
export { offlineBackup, rotateCredentialKey, type OfflineBackupManifest } from "./offline.ts";
export type * from "./types.ts";
