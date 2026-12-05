// Credentials (08 §5): listed without values (with the workflows that use
// them), read masked ("__secret__"), created, changed, deleted and tested.
// Changes are audited by id and type, never their data.
import type { WorkflowService } from "@pi2web/workflows";
import { WorkflowError } from "@pi2web/workflows";
import { credentialUsage } from "@pi2web/workflows/credentials/usage";
import { testCredential } from "@pi2web/workflows/http/auth";
import { oauthRedirectUri } from "@pi2web/workflows/http/oauth2";
import { matchesDisplayOptions } from "@pi2web/workflows/parameters";
import { ApiError } from "./api-error.ts";

const NOT_FOUND = "Credential not found";

export class CredentialActions {
  readonly #service: () => WorkflowService;

  /** `service` throws while the workflow service is unavailable. */
  constructor(service: () => WorkflowService) {
    this.#service = service;
  }

  list(type: string | undefined) {
    const service = this.#service();
    const usage = credentialUsage(service.store);
    const items = service.credentials.list(type).map((credential) => ({ ...credential, usedBy: usage.get(credential.id) ?? [] }));
    return { items, keyStatus: service.credentials.keyStatus() };
  }

  /** The repository checks name, type and data (unknown type, missing name, name taken). */
  create(input: { name: unknown; type: unknown; data: unknown }) {
    const service = this.#service();
    const created = service.credentials.create(input);
    service.executions.audit("credential_created", { credentialId: created.id, data: { type: created.type } });
    return { id: created.id, name: created.name, type: created.type };
  }

  /** The credential types (built-in and plugins') and the OAuth2 redirect URL at the admin UI's origin. */
  types(adminOrigin: string) {
    return { types: this.#service().registry.credentialTypes(), oauthRedirectUrl: oauthRedirectUri(adminOrigin) };
  }

  masked(id: string) {
    return this.#service().credentials.masked(this.#existing(id));
  }

  /** "__secret__" in `data` keeps the stored value. */
  update(id: string, changes: { name?: unknown; data?: unknown }) {
    const service = this.#service();
    const updated = service.credentials.update(this.#existing(id), {
      ...(changes.name !== undefined ? { name: changes.name } : {}),
      ...(changes.data !== undefined ? { data: changes.data } : {}),
    });
    service.executions.audit("credential_updated", { credentialId: id });
    return { id: updated.id, name: updated.name, type: updated.type };
  }

  /** A credential workflows use goes only with `force`. */
  delete(id: string, force: boolean): void {
    const service = this.#service();
    this.#existing(id);
    const usedBy = credentialUsage(service.store).get(id) ?? [];
    if (usedBy.length && !force) throw new ApiError("credential_in_use", `The credential is used by ${usedBy.length} workflow(s)`, { usedBy });
    service.credentials.delete(id);
    service.executions.audit("credential_deleted", { credentialId: id });
  }

  /**
   * It decrypts and its required fields are set; then a plugin type's test asks the service,
   * an OAuth2 type gets a token. Webhook credential types have no remote end to ask.
   */
  async test(id: string): Promise<{ ok: boolean; message: string }> {
    const service = this.#service();
    this.#existing(id);
    let decrypted: ReturnType<typeof service.credentials.decrypt>;
    try {
      decrypted = service.credentials.decrypt(id);
    } catch (error) {
      if (error instanceof WorkflowError) return { ok: false, message: error.message };
      throw error;
    }
    const { data, summary } = decrypted;
    const type = service.registry.credentialType(summary.type);
    const missing = (type?.properties ?? [])
      .filter((property) => property.required && matchesDisplayOptions(property.displayOptions, data as never))
      .filter((property) => data[property.name] === undefined || data[property.name] === "")
      .map((property) => property.displayName);
    if (missing.length) return { ok: false, message: `Missing: ${missing.join(", ")}` };
    const credentialModule = service.registry.credentialModule(summary.type);
    const remote = type
      ? await testCredential(
          { id, name: summary.name, type, ...(credentialModule ? { module: credentialModule } : {}), data: { ...data } },
          { save: (credentialId, next) => service.credentials.update(credentialId, { data: next }), addSecret: () => {} },
        )
      : undefined;
    return remote ?? { ok: true, message: "The credential is complete and can be decrypted" };
  }

  #existing(id: string): string {
    if (!this.#service().credentials.summary(id)) throw new ApiError("not_found", NOT_FOUND);
    return id;
  }
}
