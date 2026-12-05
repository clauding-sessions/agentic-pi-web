// One way for nodes and triggers to reach a credential (11 §3, P7): the node's reference
// must name a credential of the declared type; values go to `getCredentials` callers or are applied
// to a request (auth.ts) without the node seeing them.

import { WorkflowError } from "../errors.ts";
import type { HttpRequestOptions } from "../node-helper-types.ts";
import type { NodeTypeRegistry } from "../registry.ts";
import type { WorkflowNode } from "../types.ts";
import { requestWithCredential, type CredentialForRequest } from "./auth.ts";
import { performHttpRequest } from "./request.ts";

export interface ResolvedCredentialRecord {
  id: string;
  name: string;
  type: string;
  data: Record<string, unknown>;
}

export interface CredentialAccessDeps {
  resolveCredential?: (id: string) => ResolvedCredentialRecord;
  registry: () => NodeTypeRegistry;
  save?: (id: string, data: Record<string, unknown>) => void;
  /** Every credential use (12 §7 audit). */
  used?: (credential: ResolvedCredentialRecord, node: WorkflowNode) => void;
}

export function credentialAccess(deps: CredentialAccessDeps) {
  const resolve = (node: WorkflowNode, name: string): ResolvedCredentialRecord => {
    const reference = node.credentials?.[name];
    if (!reference?.id) throw new WorkflowError("missing_credential", `Node "${node.name}" has no ${name} credential`);
    if (!deps.resolveCredential) throw new WorkflowError("missing_credential", "Credentials are not available");
    const credential = deps.resolveCredential(reference.id);
    if (credential.type !== name) throw new WorkflowError("missing_credential", `Credential "${credential.name}" is no ${name} credential`);
    try {
      deps.used?.(credential, node);
    } catch {
      // auditing never fails a node
    }
    return credential;
  };
  return {
    /** The values, for `getCredentials` (the node declared the type). */
    data(node: WorkflowNode, name: string): ResolvedCredentialRecord {
      return resolve(node, name);
    },
    /** `helpers.httpRequest`; `addSecret` registers values for masking. */
    async request(node: WorkflowNode, options: HttpRequestOptions, signal: AbortSignal | undefined, addSecret: (value: string) => void): Promise<unknown> {
      if (!options.credential) return performHttpRequest(options, signal);
      const name = options.credential;
      const credential = resolve(node, name);
      const registry = deps.registry();
      const type = registry.credentialType(name);
      if (!type) throw new WorkflowError("missing_credential", `Credential type "${name}" is not installed`);
      const credentialModule = registry.credentialModule(name);
      const forRequest: CredentialForRequest = { id: credential.id, name: credential.name, type, ...(credentialModule ? { module: credentialModule } : {}), data: { ...credential.data } };
      return requestWithCredential(options, forRequest, { save: (id, data) => deps.save?.(id, data), addSecret }, signal);
    },
  };
}
