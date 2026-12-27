import type { NextConfig } from "next";

const config: NextConfig = {
  devIndicators: false,
  // Next serves ranges locally. On Cloudflare the edge handler serves these URLs.
  async rewrites() {
    return [
      "/demo.mp4",
      "/demo.webm",
      "/onboarding-demo.mp4",
      "/onboarding-demo.webm",
    ].map((source) => ({
      source,
      destination: "/recordings" + source,
    }));
  },
  env: { TAKA_RELEASE: /^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA ?? "") ?
    process.env.GITHUB_SHA!.slice(0, 12) : "local" },
  async headers() {
    return [
      {
        source: "/oauth/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'none'",
          },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
      {
        source: "/invite/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'none'",
          },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
      {
        source: "/live/bundles/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      {
        source: "/live/:file",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
        ],
      },
      {
        source: "/brand/:file((?!.*\\.webmanifest$).*)",
        headers: [
          { key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" },
        ],
      },
      {
        source: "/brand/:file(.*\\.webmanifest)",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600" },
        ],
      },
      {
        source: "/site/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
        ],
      },
      {
        source: "/demo/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
        ],
      },
      {
        source: "/push-sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, must-revalidate" },
        ],
      },
      {
        source: "/taka.webmanifest",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600" },
        ],
      },
    ];
  },
  ...(process.env.TAKA_WORKER === "1"
    ? {
        output: "standalone" as const,
        turbopack: {
          resolveAlias: { "@/lib/runtime": "./src/lib/runtime-cloudflare.ts" },
        },
      }
    : { serverExternalPackages: ["better-auth", "@better-auth/passkey"] }),
};
export default config;
