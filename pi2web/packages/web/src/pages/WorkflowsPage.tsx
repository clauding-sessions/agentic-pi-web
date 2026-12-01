// Every /workflows/** page: translations and the area's stylesheets (React
// Flow's base sheet, then ours on the theme tokens).
import "@xyflow/react/dist/base.css";
import "../app/workflows/workflows.css";
import { useEffect } from "react";
import { WorkflowsApp } from "@/components/workflows/WorkflowsApp";
import { I18nProvider } from "@/hooks/useI18n";

export function WorkflowsPage() {
  useEffect(() => {
    const previous = document.title;
    document.title = "Workflows · Pi2Web";
    return () => {
      document.title = previous;
    };
  }, []);
  return (
    <I18nProvider>
      <WorkflowsApp />
    </I18nProvider>
  );
}
