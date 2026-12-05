import { ChosenFolders, FileIndex } from "@pi2web/files";
import { gitHiddenReasons, gitListFiles } from "@pi2web/git";
import type { P2wModule } from "@pi2web/server";
import { fileIndexRoutes } from "./controllers/file-index-routes.ts";
import { fileManagerRoutes } from "./controllers/file-manager-routes.ts";
import { folderRoutes } from "./controllers/folder-routes.ts";
import { readRoutes } from "./controllers/read-routes.ts";
import { MAX_UPLOAD_REQUEST_BYTES, writeRoutes } from "./controllers/write-routes.ts";
import { FileIndexService } from "./services/file-index-service.ts";
import { FileManagerService } from "./services/file-manager-service.ts";
import { FileReadService } from "./services/file-read-service.ts";
import { localScope } from "./services/file-scope.ts";
import { FileWriteService } from "./services/file-write-service.ts";
import { FolderService } from "./services/folder-service.ts";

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
    readRoutes(app, new FileReadService(scope, gitHiddenReasons), ctx.config.frameAncestors);
    writeRoutes(app, new FileWriteService(scope, chosen));
    fileIndexRoutes(app, new FileIndexService(scope, new FileIndex(gitListFiles)));
    folderRoutes(app, new FolderService(ctx.config.home, chosen));
    fileManagerRoutes(app, new FileManagerService(scope, ctx.config.host));
  },
};
