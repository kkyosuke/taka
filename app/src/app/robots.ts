import type { MetadataRoute } from "next";
import { disallowedPaths, siteOrigin } from "../shared/seo.ts";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [...disallowedPaths],
    },
    sitemap: `${siteOrigin}/sitemap.xml`,
  };
}
