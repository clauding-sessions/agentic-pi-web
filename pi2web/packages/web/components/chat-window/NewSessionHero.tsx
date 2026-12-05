// Above a fresh composer: the logo, "Pi2Web" with its versions line, and where the session starts
// (.new-session-brand, .new-session-meta and .new-session-context in app/globals.css), on the
// composer's left edge.
import type { ReactNode } from "react";
import { NewSessionVersions } from "../NewSessionVersions";

export function NewSessionHero({ isMobile, contextBar }: { isMobile: boolean; contextBar?: ReactNode }) {
  return (
    <div className="new-session-hero" style={{ paddingLeft: 16, paddingRight: isMobile ? 16 : 52 }}>
      <div className="new-session-hero-inner" style={{ maxWidth: "var(--chat-content-max-width, 820px)" }}>
        <div className="new-session-brand">
          <img src="/icons/apple-touch-icon.png" width={40} height={40} alt="" fetchPriority="high" className="new-session-logo" />
          <div className="new-session-brand-text">
            <span className="new-session-brand-name">Pi2Web</span>
            <NewSessionVersions />
          </div>
        </div>
        {contextBar}
      </div>
    </div>
  );
}
