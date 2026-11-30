// [agentic-fork] The workflow area's frame: translations and its stylesheets (React Flow's base
// sheet, then ours on the theme tokens). Behind the web password like `/` (proxy.ts).
import type { Metadata } from "next";
import { I18nProvider } from "@/hooks/useI18n";
import "@xyflow/react/dist/base.css";
import "./workflows.css";

export const metadata: Metadata = { title: "Workflows · Pi Web" };

export default function WorkflowsLayout({ children }: { children: React.ReactNode }) {
  return <I18nProvider>{children}</I18nProvider>;
}
