// Credentials (08 §5): listed without values, read masked ("__secret__"),
// tested, and the credential types with their form properties.
import { readJson, readQuery, type App } from "@pi2web/server";
import { WorkflowError } from "@pi2web/workflows";
import { credentialUsage } from "@pi2web/workflows/credentials/usage";
import { testCredential } from "@pi2web/workflows/http/auth";
import { oauthRedirectUri } from "@pi2web/workflows/http/oauth2";
import { matchesDisplayOptions } from "@pi2web/workflows/parameters";
import { ApiError, handled, idParam, webhookBase, type RouteDeps } from "./http.ts";
import { CreateCredentialBody, CredentialsQuery, ForceQuery, UpdateCredentialBody } from "./schemas.ts";

const NOT_FOUND = "Credential not found";

export function credentialRoutes(app: App, deps: RouteDeps): void {
  /** The credential's id, if it exists. */
  const existing = (id: string) => {
    if (!deps.service().credentials.summary(id)) throw new ApiError("not_found", NOT_FOUND, 404);
    return id;
  };

  app.get(
    "/api/workflows/credentials",
    handled((c) => {
      const { type } = readQuery(c, CredentialsQuery);
      const service = deps.service();
      const usage = credentialUsage(service.store);
      const items = service.credentials.list(type).map((credential) => ({ ...credential, usedBy: usage.get(credential.id) ?? [] }));
      return c.json({ items, keyStatus: service.credentials.keyStatus() });
    }),
  );

  app.post(
    "/api/workflows/credentials",
    handled(async (c) => {
      const body = await readJson(c, CreateCredentialBody);
      const service = deps.service();
      // The repository checks name, type and data (unknown type, missing name, name taken).
      const created = service.credentials.create({ name: body.name, type: body.type, data: body.data });
      service.executions.audit("credential_created", { credentialId: created.id, data: { type: created.type } });
      return c.json({ id: created.id, name: created.name, type: created.type }, 201);
    }),
  );

  app.get(
    "/api/workflows/credential-types",
    handled((c) => {
      const service = deps.service();
      return c.json({ types: service.registry.credentialTypes(), oauthRedirectUrl: oauthRedirectUri(webhookBase(service, c.req.raw)) });
    }),
  );

  app.get(
    "/api/workflows/credentials/:id",
    handled((c) => c.json(deps.service().credentials.masked(existing(idParam(c, "id", NOT_FOUND))))),
  );

  app.put(
    "/api/workflows/credentials/:id",
    handled(async (c) => {
      const id = existing(idParam(c, "id", NOT_FOUND));
      const body = await readJson(c, UpdateCredentialBody);
      const service = deps.service();
      // "__secret__" in `data` keeps the stored value.
      const updated = service.credentials.update(id, { ...(body.name !== undefined ? { name: body.name } : {}), ...(body.data !== undefined ? { data: body.data } : {}) });
      service.executions.audit("credential_updated", { credentialId: id });
      return c.json({ id: updated.id, name: updated.name, type: updated.type });
    }),
  );

  app.delete(
    "/api/workflows/credentials/:id",
    handled((c) => {
      const id = existing(idParam(c, "id", NOT_FOUND));
      const { force } = readQuery(c, ForceQuery);
      const service = deps.service();
      const usedBy = credentialUsage(service.store).get(id) ?? [];
      if (usedBy.length && force !== "1") throw new ApiError("credential_in_use", `The credential is used by ${usedBy.length} workflow(s)`, 409, { usedBy });
      service.credentials.delete(id);
      service.executions.audit("credential_deleted", { credentialId: id });
      return c.body(null, 204);
    }),
  );

  // It decrypts and its required fields are set; then a plugin type's test asks the service,
  // an OAuth2 type gets a token. Webhook credential types have no remote end to ask.
  app.post(
    "/api/workflows/credentials/:id/test",
    handled(async (c) => {
      const id = existing(idParam(c, "id", NOT_FOUND));
      const service = deps.service();
      let decrypted: ReturnType<typeof service.credentials.decrypt>;
      try {
        decrypted = service.credentials.decrypt(id);
      } catch (error) {
        if (error instanceof WorkflowError) return c.json({ ok: false, message: error.message });
        throw error;
      }
      const { data, summary } = decrypted;
      const type = service.registry.credentialType(summary.type);
      const missing = (type?.properties ?? [])
        .filter((property) => property.required && matchesDisplayOptions(property.displayOptions, data as never))
        .filter((property) => data[property.name] === undefined || data[property.name] === "")
        .map((property) => property.displayName);
      if (missing.length) return c.json({ ok: false, message: `Missing: ${missing.join(", ")}` });
      const credentialModule = service.registry.credentialModule(summary.type);
      const remote = type
        ? await testCredential(
            { id, name: summary.name, type, ...(credentialModule ? { module: credentialModule } : {}), data: { ...data } },
            { save: (credentialId, next) => service.credentials.update(credentialId, { data: next }), addSecret: () => {} },
          )
        : undefined;
      return c.json(remote ?? { ok: true, message: "The credential is complete and can be decrypted" });
    }),
  );
}
