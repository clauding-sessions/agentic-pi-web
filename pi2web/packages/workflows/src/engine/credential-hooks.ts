// The engine hooks that hand credentials to nodes: `getCredentials` for nodes that read one,
// `httpRequest` for nodes that only send requests with one (P7). Every value used is added to
// the run's secrets and every use is audited.
import { secretStrings } from "../credentials/store.ts";
import { WorkflowError } from "../errors.ts";
import type { HttpRequestOptions } from "../node-helper-types.ts";
import type { WorkflowNode } from "../types.ts";
import type { ExecutionSecrets } from "./execution-secrets.ts";
import type { ExecutionManagerDependencies } from "./execution-types.ts";

/** The run a hook serves. */
export interface CredentialRun {
  executionId: string;
  workflowId: string;
}

type CredentialDependencies = Pick<ExecutionManagerDependencies, "auditLog" | "registry" | "resolveCredential" | "saveCredentialData">;

/** `ctx.getCredentials`: the node's credential of type `name`, decrypted. */
export function credentialsHook(deps: CredentialDependencies, secrets: ExecutionSecrets, run: CredentialRun) {
  return async (node: WorkflowNode, name: string): Promise<Record<string, unknown>> => {
    const reference = node.credentials?.[name];
    if (!reference?.id) throw new WorkflowError("missing_credential", `Node "${node.name}" has no ${name} credential`);
    if (!deps.resolveCredential) throw new WorkflowError("missing_credential", "Credentials are not available");
    const credential = deps.resolveCredential(reference.id);
    if (credential.type !== name) throw new WorkflowError("missing_credential", `Credential "${credential.name}" is no ${name} credential`);
    for (const secret of secretStrings(credential.data)) secrets.of(run.executionId).add(secret);
    try {
      deps.auditLog.record("credential_used", { workflowId: run.workflowId, executionId: run.executionId, credentialId: credential.id, data: { node: node.name } });
    } catch {
      // auditing never fails a node
    }
    return credential.data;
  };
}

/** `ctx.helpers.httpRequest`: the credential is applied here, its values never reach the node. */
export function httpRequestHook(deps: CredentialDependencies, secrets: ExecutionSecrets, run: CredentialRun) {
  return async (node: WorkflowNode, options: HttpRequestOptions, signal: AbortSignal): Promise<unknown> => {
    const { credentialAccess } = await import("../http/credential-access.ts");
    const runSecrets = secrets.of(run.executionId);
    const access = credentialAccess({
      ...(deps.resolveCredential ? { resolveCredential: deps.resolveCredential } : {}),
      registry: deps.registry,
      save: (id, data) => deps.saveCredentialData?.(id, data),
      used: (credential, usedBy) => {
        for (const secret of secretStrings(credential.data)) runSecrets.add(secret);
        deps.auditLog.record("credential_used", { workflowId: run.workflowId, executionId: run.executionId, credentialId: credential.id, data: { node: usedBy.name } });
      },
    });
    return access.request(node, options, signal, (value) => {
      if (value.length >= 6) runSecrets.add(value);
    });
  };
}
