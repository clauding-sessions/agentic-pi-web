import type { P2wModule } from "@pi2web/server";
import { indexRoutes } from "./index-route.ts";
import { readRoutes } from "./read-routes.ts";
import { createFileAccess } from "./roots.ts";
import { MAX_UPLOAD_REQUEST_BYTES, writeRoutes } from "./write-routes.ts";

export const filesModule: P2wModule = {
  name: "files",
  bodyLimits: [{ path: /^\/api\/files\//, maxBytes: MAX_UPLOAD_REQUEST_BYTES }],
  routes(app, ctx) {
    const access = createFileAccess(ctx);
    indexRoutes(app, access);
    readRoutes(app, ctx, access);
    writeRoutes(app, ctx, access);
  },
};
