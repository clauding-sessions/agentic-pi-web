// The models a folder offers, as a settings panel lists them for a choice.
// The list follows the folder's trust: GET /api/models leaves out an untrusted
// project's extensions, which can register providers. Trust can change while a
// panel stays mounted (hidden) in Settings, by trusting from Settings › MCP; a
// new decision loads the list again in place.
import { useEffect, useState } from "react";
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { readModelChoices } from "@/lib/api/models";
import { errorMessage } from "@/lib/errors";
import type { ModelsData } from "@/lib/models-settings/models-cache";
import { projectTrustReloadKey } from "@/lib/settings/settings-ui";

export function useModelChoices(cwd: string, trust: ProjectTrustStatus | null | undefined) {
  const [models, setModels] = useState<ModelsData["modelList"]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const trustKey = projectTrustReloadKey(trust);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const data = await readModelChoices(cwd, controller.signal);
        setModels(data.modelList ?? []);
        setError(data.modelError ?? null);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(errorMessage(cause));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [cwd, trustKey]);

  return { models, loading, error };
}
