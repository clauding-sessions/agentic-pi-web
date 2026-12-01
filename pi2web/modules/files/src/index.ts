import { ChosenFolders, FileIndex } from "@pi2web/files";
import { gitHiddenReasons, gitListFiles } from "@pi2web/git";
import type { P2wModule } from "@pi2web/server";
import { fileIndexRoutes } from "./file-index-routes.ts";
import { fileManagerRoutes } from "./file-manager.ts";
import { folderRoutes } from "./folder-routes.ts";
import { readRoutes } from "./read-routes.ts";
import { localScope } from "./scope.ts";
import { MAX_UPLOAD_REQUEST_BYTES, writeRoutes } from "./write-routes.ts";

export const filesModule: P2wModule = {
  name: "files",
  bodyLimits: [{ path: /^\/api\/files\//, maxBytes: MAX_UPLOAD_REQUEST_BYTES }],
  // Android Chrome shows a PDF in the viewer as a placeholder whose Open link
  // arrives cross-site without Origin. A `.pdf` is only ever served as
  // `application/pdf` (or a download), never a document that runs our script.
  navigationPaths: [/^\/api\/files\/.+\.pdf$/i],
  routes(app, ctx) {
    const scope = localScope(ctx);
    const chosen = ChosenFolders.at(ctx.config.stateDir);
    readRoutes(app, scope, gitHiddenReasons, ctx.config.frameAncestors);
    writeRoutes(app, scope, chosen);
    fileIndexRoutes(app, scope, new FileIndex(gitListFiles));
    folderRoutes(app, ctx, chosen);
    fileManagerRoutes(app, ctx, scope);
  },
};
