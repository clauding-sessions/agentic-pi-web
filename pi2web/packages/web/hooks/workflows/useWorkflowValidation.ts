// [agentic-fork] The editor's issues and the ports of node types that compute them, checked by the
// server 400 ms after the last edit. A save, an accepted proposal or a restore brings its own.
import { useEffect, useState } from "react";
import { workflowApi } from "@/lib/api/workflows";
import type { ServerPorts } from "@/lib/workflows/client/ports";
import type { Issue, WorkflowFile } from "@/lib/workflows/types";

export function useWorkflowValidation(workflow: WorkflowFile) {
  const [issues, setIssues] = useState<Issue[]>([]);
  const [serverPorts, setServerPorts] = useState<ServerPorts>({});

  useEffect(() => {
    const timer = window.setTimeout(() => {
      workflowApi.validate(workflow).then((body) => {
        setIssues(body.issues);
        setServerPorts(body.ports ?? {});
      }).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [workflow]);

  return { issues, setIssues, serverPorts };
}
