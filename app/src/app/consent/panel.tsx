import type { ComponentProps } from "react";
import ConsentForm from "./form";

export default function ConsentPanel(props: ComponentProps<typeof ConsentForm>) {
  return (
    <>
      <link rel="stylesheet" href="/demo/headermetrics.css" precedence="default" />
      <header className="consent-header" role="banner">
        <div className="consent-header-inner">
          <img src="/brand/icon.svg" alt="" width={34} height={34} />
          <img src="/brand/wordmark.svg" alt="TAKA" width={79} />
        </div>
      </header>
      <div className="consent-content">
        <ConsentForm {...props} />
      </div>
    </>
  );
}
