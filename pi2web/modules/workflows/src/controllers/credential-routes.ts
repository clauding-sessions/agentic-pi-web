// Credentials (08 §5):
//   GET    /api/workflows/credentials          ?type= (never values, usedBy, keyStatus) | POST { name, type, data }
//   GET    /api/workflows/credential-types     the types with their form properties, and the OAuth2 redirect URL
//   GET    /api/workflows/credentials/:id      masked ("__secret__") | PUT { name?, data? } | DELETE ?force=1
//   POST   /api/workflows/credentials/:id/test
import { readJson, readQuery, type App } from "@pi2web/server";
import { CreateCredentialBody, CredentialsQuery, ForceQuery, UpdateCredentialBody } from "../models/schemas.ts";
import type { CredentialActions } from "../services/credential-actions.ts";
import { adminBase, handled, idParam, type Ctx } from "./http.ts";

export function credentialRoutes(app: App, credentials: CredentialActions): void {
  const credentialId = (c: Ctx) => idParam(c, "id", "Credential not found");

  app.get(
    "/api/workflows/credentials",
    handled((c) => c.json(credentials.list(readQuery(c, CredentialsQuery).type))),
  );

  app.post(
    "/api/workflows/credentials",
    handled(async (c) => {
      const body = await readJson(c, CreateCredentialBody);
      return c.json(credentials.create({ name: body.name, type: body.type, data: body.data }), 201);
    }),
  );

  app.get(
    "/api/workflows/credential-types",
    handled((c) => c.json(credentials.types(adminBase(c.req.raw)))),
  );

  app.get(
    "/api/workflows/credentials/:id",
    handled((c) => c.json(credentials.masked(credentialId(c)))),
  );

  app.put(
    "/api/workflows/credentials/:id",
    handled(async (c) => {
      const id = credentialId(c);
      return c.json(credentials.update(id, await readJson(c, UpdateCredentialBody)));
    }),
  );

  app.delete(
    "/api/workflows/credentials/:id",
    handled((c) => {
      credentials.delete(credentialId(c), readQuery(c, ForceQuery).force === "1");
      return c.body(null, 204);
    }),
  );

  app.post(
    "/api/workflows/credentials/:id/test",
    handled(async (c) => c.json(await credentials.test(credentialId(c)))),
  );
}
