"use client";

// [agentic-fork] Every /workflows/** page (09-ui.md §1). The area renders on the client like `/`,
// and its code is a lazy chunk so the chat bundle does not grow.
import dynamic from "next/dynamic";

const WorkflowsApp = dynamic(() => import("@/components/workflows/WorkflowsApp").then((module) => module.WorkflowsApp), { ssr: false });

export default function WorkflowsPage() {
  return <WorkflowsApp />;
}
