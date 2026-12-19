import Script from "next/script";

export default function PwaStartup() {
  return <>
    <link rel="stylesheet" href="/live/pwa-startup.css" precedence="default" />
    <div className="pwa-startup" data-startup="auth">
      <div className="pwa-startup-wash" />
      <div className="pwa-startup-content">
        <img src="/brand/mascot.svg" width={88} height={88} alt="" />
        <span className="pwa-startup-label" role="status">起動中…</span>
      </div>
      <Script src="/live/pwa-startup.js" strategy="afterInteractive" />
    </div>
  </>;
}
