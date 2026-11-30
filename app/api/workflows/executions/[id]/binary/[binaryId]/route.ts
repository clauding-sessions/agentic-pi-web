// [agentic-fork] GET ?download=1 an item's binary data (08 §3), behind the password.
import { createReadStream } from "fs";
import { Readable } from "stream";
import { apiError, errorResponse } from "@/lib/workflows/api";
import { BinaryStore } from "@/lib/workflows/engine/binary";
import { workflowDataDir } from "@/lib/workflows/paths";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

/** Shown inline only when a browser cannot run it as a page of this origin. */
const INLINE_SAFE = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain|application\/json)$/;

export async function GET(request: Request, { params }: { params: Promise<{ id: string; binaryId: string }> }) {
  try {
    const { binaryId } = await params;
    const service = getWorkflowService();
    const file = new BinaryStore(workflowDataDir(service.agentDir)).file(binaryId);
    if (!file) return apiError("not_found", "Binary data not found");
    const download = new URL(request.url).searchParams.get("download") === "1" || !INLINE_SAFE.test(file.meta.mimeType);
    const name = (file.meta.fileName ?? binaryId).replace(/["\r\n]/g, "_");
    return new Response(Readable.toWeb(createReadStream(file.path)) as ReadableStream, {
      headers: {
        "Content-Type": INLINE_SAFE.test(file.meta.mimeType) ? file.meta.mimeType : "application/octet-stream",
        "Content-Length": String(file.size),
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(file.meta.fileName ?? binaryId)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
