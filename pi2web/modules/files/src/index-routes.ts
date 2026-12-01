// GET /api/file-index?cwd=<abs>[&q=…]: the composer's @-mention files.
// Without q: { files, truncated }, the browser's own index (capped). With q:
// { matches }, ranked against the whole listing on the server. Guarded by the
// same allowed folders as /api/files.
import { authorizePath, buildFileIndex, type FileRoots } from "@pi2web/files";
import { fail, readQuery, type App, type ServerContext } from "@pi2web/server";
import { answerFileErrors } from "./context.ts";
import { FileIndexQuery } from "./schemas.ts";

const MAX_QUERY_LENGTH = 500;

export function indexRoutes(app: App, ctx: ServerContext, roots: FileRoots): void {
  const index = buildFileIndex(ctx.processes.env);
  app.get("/api/file-index", (c) =>
    answerFileErrors(c, async () => {
      const { cwd, q } = readQuery(c, FileIndexQuery);
      const allowed = await authorizePath(cwd, await roots.get());
      if (!allowed.stat?.isDirectory() || !allowed.real) fail(400, "Not a directory");
      const query = q?.slice(0, MAX_QUERY_LENGTH) ?? "";
      if (query) return c.json({ matches: await index.search(allowed.real, query) });
      return c.json(await index.files(allowed.real));
    }),
  );
}
