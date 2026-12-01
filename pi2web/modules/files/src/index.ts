import type { P2wModule } from "@pi2web/server";
import { cwdRoutes } from "./cwd-routes.ts";
import { explorerRoutes } from "./explorer.ts";
import { fileIndexRoutes } from "./index-route.ts";
import { readRoutes } from "./read-routes.ts";
import { MAX_UPLOAD_REQUEST_BYTES, writeRoutes } from "./write-routes.ts";

export const filesModule: P2wModule = {
  name: "files",
  bodyLimits: [{ path: /^\/api\/files\//, maxBytes: MAX_UPLOAD_REQUEST_BYTES }],
  // Android Chrome shows a PDF as a placeholder whose Open link arrives
  // cross-site without Origin. A path ending in .pdf answers JSON, an SSE
  // stream or the PDF itself (nosniff): nothing that runs script in our origin.
  navigationPaths: [/^\/api\/files\/.+\.pdf$/i],
  routes(app, ctx) {
    cwdRoutes(app, ctx);
    explorerRoutes(app, ctx);
    fileIndexRoutes(app, ctx);
    readRoutes(app, ctx);
    writeRoutes(app, ctx);
  },
};
