import type { Metadata } from "next";
import { notFoundContent, notFoundMetadata } from "@/shared/not-found";
import "./not-found.css";

export const metadata: Metadata = notFoundMetadata;

// Static 404 page: never queries D1, reads cookies, or reflects the requested URL path.
export default function NotFound() {
  return (
    <section className="panel login not-found" aria-labelledby="not-found-title">
      <div className="sky">
        <img width={86} height={86} src="/brand/mascot.svg" alt="" />
      </div>
      <span className="not-found-badge">{notFoundContent.code}</span>
      <h1 id="not-found-title">{notFoundContent.heading}</h1>
      <p className="intro">{notFoundContent.description}</p>
      <a href={notFoundContent.primaryLink.href} className="not-found-action">
        {notFoundContent.primaryLink.label}
      </a>
      <nav className="not-found-links" aria-label="関連リンク">
        {notFoundContent.secondaryLinks.map((link) => (
          <a key={link.href} href={link.href}>
            {link.label}
          </a>
        ))}
      </nav>
    </section>
  );
}
