import type { FileRoots } from "@pi2web/files";
import type { P2wModule } from "@pi2web/server";
import { createRoots } from "./context.ts";
import { indexRoutes } from "./index-routes.ts";
import { readRoutes } from "./read-routes.ts";
import { MAX_UPLOAD_REQUEST_BYTES, writeRoutes } from "./write-routes.ts";

export { countFileWatches } from "./watch.ts";

/** The module, with its allowed folders reachable for T5.4's folder choice (`allow`). */
export function createFilesModule(): P2wModule & { roots(): FileRoots | undefined } {
  let roots: FileRoots | undefined;
  return {
    name: "files",
    bodyLimits: [{ path: /^\/api\/files\//, maxBytes: MAX_UPLOAD_REQUEST_BYTES }],
    // Android Chrome shows a PDF it will not frame as a placeholder whose "Open"
    // arrives cross-site without Origin. Reading has no side effects.
    navigationPaths: [/^\/api\/files\/.+\.pdf$/i],
    routes(app, ctx) {
      roots = createRoots(ctx);
      readRoutes(app, ctx, roots);
      writeRoutes(app, ctx, roots);
      indexRoutes(app, ctx, roots);
    },
    roots: () => roots,
  };
}

export const filesModule = createFilesModule();
