// The app's entry: global styles, then the page for the current path.
import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import "./fonts.css";
import "./globals.css";
import "./settings.css";
import "./sidebar.css";
import "./sidebar-menu.css";
import "./debug-panel.css";
import "./app-shell.css";
// Fork design layer: last, so it restyles the sheets above (app/design/README.md).
import "./design/index.css";
import { AppShell } from "@/components/AppShell";
import { PwaRegistration } from "@/components/PwaRegistration";
import { I18nProvider } from "@/hooks/useI18n";
import { lazyComponent } from "@/components/LazyComponent";
import { usePathname } from "@/hooks/useRouter";
import { LoginPage } from "./pages/LoginPage";

// The workflow area is its own chunk, so the chat bundle does not grow.
const WorkflowsPage = lazyComponent(() => import("./pages/WorkflowsPage").then((module) => module.WorkflowsPage));

function Page() {
  const pathname = usePathname();
  if (pathname === "/login") return <LoginPage />;
  if (pathname === "/workflows" || pathname.startsWith("/workflows/")) return <WorkflowsPage />;
  return (
    <Suspense>
      <I18nProvider>
        <AppShell />
      </I18nProvider>
    </Suspense>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");
createRoot(root).render(
  <StrictMode>
    <Page />
    <PwaRegistration />
  </StrictMode>,
);
