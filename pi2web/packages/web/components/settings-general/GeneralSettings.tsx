// Settings › General: the sections, top to bottom. Each one loads and saves its own settings.
import { HttpProxyForm } from "../HttpProxyForm";
import { TitleModelSetting } from "../TitleModelSetting";
import { useI18n } from "@/hooks/useI18n";
import { AppearanceSection } from "./AppearanceSection";
import { BuiltinToolsSection } from "./BuiltinToolsSection";
import { ChatSection } from "./ChatSection";
import { LanguageSection } from "./LanguageSection";
import { NoticesSection } from "./NoticesSection";
import { PushSection } from "./PushSection";
import { SidebarSection } from "./SidebarSection";
import { SignOutSection } from "./SignOutSection";
import { TypographySection } from "./TypographySection";

export function GeneralSettings({ sessionId, onSessionReloaded, quoteSelectionEnabled, onQuoteSelectionChange }: {
  sessionId: string | null;
  onSessionReloaded: () => void;
  quoteSelectionEnabled: boolean;
  onQuoteSelectionChange: (enabled: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="settings-general">
      <AppearanceSection />
      <TypographySection />
      <ChatSection quoteSelectionEnabled={quoteSelectionEnabled} onQuoteSelectionChange={onQuoteSelectionChange} />
      <NoticesSection sessionId={sessionId} onSessionReloaded={onSessionReloaded} />
      <SidebarSection />
      <BuiltinToolsSection />
      <TitleModelSetting />
      <section className="settings-general-section">
        <HttpProxyForm label={t("settings.httpProxy")} />
      </section>
      <PushSection />
      <LanguageSection />
      <SignOutSection />
    </div>
  );
}
