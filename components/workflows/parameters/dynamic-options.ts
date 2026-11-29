"use client";

// [agentic-fork] Options a property loads at runtime (`typeOptions.loadOptionsMethod`). Projects come
// from POST /api/workflows/node-options; models from GET /api/models, which already applies
// enabledModels and the selector's order. Each method is fetched once per page.

import { useEffect, useState } from "react";
import type { OptionValue } from "@/lib/workflows/node-types";
import type { Params } from "@/lib/workflows/types";
import { workflowApi } from "@/lib/workflows/client/api";

const cache = new Map<string, Promise<OptionValue[]>>();

async function loadModels(cwd: string | undefined): Promise<OptionValue[]> {
  const search = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
  const response = await fetch(`/api/models${search}`);
  if (!response.ok) return [];
  const body = await response.json() as { modelList?: { id: string; name: string; provider: string; providerName?: string }[] };
  return (body.modelList ?? []).map((model) => ({
    name: model.name,
    value: `${model.provider}/${model.id}`,
    description: `${model.providerName ?? model.provider} · ${model.name}`,
  }));
}

export function loadDynamicOptions(method: string, nodeType: string, parameters: Params): Promise<OptionValue[]> {
  const cwd = method === "models" && typeof parameters.cwd === "string" && parameters.cwd && !parameters.cwd.startsWith("=") ? parameters.cwd : undefined;
  const key = `${method}:${cwd ?? ""}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = method === "models"
      ? loadModels(cwd)
      : workflowApi.nodeOptions(method, nodeType, parameters).then((body) => body.options);
    pending = pending.catch(() => {
      cache.delete(key);
      return [];
    });
    cache.set(key, pending);
  }
  return pending;
}

export function useDynamicOptions(method: string | undefined, nodeType: string, parameters: Params): { options: OptionValue[] } {
  const [options, setOptions] = useState<OptionValue[]>([]);
  const cwd = typeof parameters.cwd === "string" ? parameters.cwd : "";
  useEffect(() => {
    if (!method) return;
    let live = true;
    void loadDynamicOptions(method, nodeType, method === "models" ? { cwd } : {}).then((next) => {
      if (live) setOptions(next);
    });
    return () => {
      live = false;
    };
  }, [method, nodeType, cwd]);
  return { options: method ? options : [] };
}
