"use client";

// [agentic-fork] Options a property loads at runtime (`typeOptions.loadOptionsMethod`). Projects come
// from POST /api/workflows/node-options; models from GET /api/models, which already applies
// enabledModels and the selector's order. Each method is fetched once per page.

import { createContext, useContext, useEffect, useState } from "react";
import type { OptionValue } from "@/lib/workflows/node-types";
import type { Params } from "@/lib/workflows/types";
import { workflowApi } from "@/lib/workflows/client/api";

const cache = new Map<string, Promise<OptionValue[]>>();

/** The project folder options depend on (profiles, skills, MCP servers): the agent's, also for its sub-nodes. */
export const OptionsCwdContext = createContext<string | undefined>(undefined);

/** Drops cached lists, e.g. after a new agent profile was saved. */
export function invalidateDynamicOptions(method?: string): void {
  for (const key of [...cache.keys()]) if (!method || key.startsWith(`${method}:`)) cache.delete(key);
}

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
  const cwd = typeof parameters.cwd === "string" && parameters.cwd && !parameters.cwd.startsWith("=") ? parameters.cwd : undefined;
  const key = `${method}:${cwd ?? ""}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = method === "models"
      ? loadModels(cwd)
      : workflowApi.nodeOptions(method, nodeType, parameters, cwd).then((body) => body.options);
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
  const contextCwd = useContext(OptionsCwdContext);
  const own = typeof parameters.cwd === "string" && !parameters.cwd.startsWith("=") ? parameters.cwd : "";
  const cwd = own || contextCwd || "";
  useEffect(() => {
    if (!method) return;
    let live = true;
    void loadDynamicOptions(method, nodeType, cwd ? { cwd } : {}).then((next) => {
      if (live) setOptions(next);
    });
    return () => {
      live = false;
    };
  }, [method, nodeType, cwd]);
  return { options: method ? options : [] };
}
