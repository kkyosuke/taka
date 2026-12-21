import Script from "next/script";
import type { CSSProperties } from "react";
import type { StartupCompanion } from "./startup-companion";

export default function PwaStartup({ companion }: { companion: StartupCompanion }) {
  return <>
    <link rel="stylesheet" href="/live/pwa-startup.css" precedence="default" />
    <div className="pwa-startup" data-startup="auth"
      style={{ "--launch-background": companion.launchColor } as CSSProperties}>
      <div className="pwa-startup-wash" />
      <div className="pwa-startup-content">
        <img src={companion.front} width={88} height={88} alt="" />
        <span className="pwa-startup-label" role="status">起動中…</span>
      </div>
      <Script src="/live/pwa-startup.js" strategy="afterInteractive" />
    </div>
  </>;
}
