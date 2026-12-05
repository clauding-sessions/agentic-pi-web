// [agentic-fork] A property's runtime options for the parameter form, and the project folder they depend on.

import { createContext, useContext, useEffect, useState } from "react";
import type { OptionValue } from "@/lib/workflows/node-types";
import type { Params } from "@/lib/workflows/types";
import { loadDynamicOptions } from "@/lib/workflows/client/dynamic-options";

/** The project folder options depend on (profiles, skills, MCP servers): the agent's, also for its sub-nodes. */
export const OptionsCwdContext = createContext<string | undefined>(undefined);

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
