// GET /api/sessions/:id/export (`?inline=1` to view it): pi's HTML export of
// the session, served as a sandboxed document (S3, PLAN §8 E17; see
// services/session-export.ts for its policy).
import { contentDisposition, fail, readQuery, ServiceError, type App } from "@pi2web/server";
import { ExportQuery, SessionIdSchema } from "../models/schemas.ts";
import { EXPORT_CSP, type SessionExportService } from "../services/session-export.ts";

export function exportRoutes(app: App, exports: SessionExportService): void {
  app.get("/api/sessions/:id/export", async (c) => {
    const id = SessionIdSchema.safeParse(c.req.param("id"));
    if (!id.success) fail(400, "Invalid session id");
    const { inline } = readQuery(c, ExportQuery);
    const exported = await exports.export(id.data).catch((error: unknown) => {
      // Busy: every export slot is taken.
      if (error instanceof ServiceError && error.kind === "unavailable") c.header("Retry-After", "5");
      throw error;
    });
    return c.body(exported.body, 200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": String(exported.size),
      "Content-Disposition": contentDisposition(inline === "1" ? "inline" : "attachment", exported.name, "session.html"),
      "Content-Security-Policy": EXPORT_CSP,
      "X-Frame-Options": "DENY",
      "Cache-Control": "no-store",
    });
  });
}
