// Settings › Models Test of one model: POST /api/models-config/test with the draft as it is. A result belongs to the
// draft it was asked for: an edit, another model or closing the pane drops one still on its way.

import { useCallback, useEffect, useRef, useState } from "react";
import { testModel } from "@/lib/api/models-config";
import { errorMessage } from "@/lib/errors";
import type { ModelEntry, ProviderEntry } from "@/lib/models-settings/models-json";
import type { ModelTestState } from "@/lib/models-settings/view-state";

export function useModelTest(providerName: string, provider: ProviderEntry, model: ModelEntry) {
  const [testState, setTestState] = useState<ModelTestState>({ phase: "idle" });
  const testRequestIdRef = useRef(0);

  useEffect(() => {
    testRequestIdRef.current += 1;
    setTestState({ phase: "idle" });
    // An in-flight result belongs to the old draft, including after unmount.
    return () => { testRequestIdRef.current += 1; };
  }, [providerName, provider, model]);

  const handleTest = useCallback(async () => {
    if (!model.id.trim() || testState.phase === "testing") return;
    const requestId = ++testRequestIdRef.current;
    setTestState({ phase: "testing" });
    try {
      const { ok, status, data: d } = await testModel(providerName, provider, model);
      if (requestId !== testRequestIdRef.current) return;
      if (!ok || !d.ok) {
        setTestState({
          phase: "error",
          message: d.error ?? `HTTP ${status}`,
          latencyMs: d.latencyMs,
          status: d.status,
        });
        return;
      }
      setTestState({
        phase: "success",
        latencyMs: d.latencyMs,
        status: d.status,
        responseText: d.responseText,
      });
    } catch (e) {
      if (requestId !== testRequestIdRef.current) return;
      setTestState({ phase: "error", message: errorMessage(e) });
    }
  }, [model, provider, providerName, testState.phase]);

  return { testState, setTestState, handleTest };
}
