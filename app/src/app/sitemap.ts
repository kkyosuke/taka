import type { MetadataRoute } from "next";
import { indexablePaths, siteOrigin } from "../shared/seo.ts";

export default function sitemap(): MetadataRoute.Sitemap {
  return indexablePaths.map((path) => ({
    url: `${siteOrigin}${path}`,
    changeFrequency: path === "/" ? "weekly" : "monthly",
    priority: path === "/" ? 1 : 0.4,
  }));
}
