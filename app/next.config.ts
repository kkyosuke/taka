import type { NextConfig } from "next";

const config: NextConfig = {
  devIndicators: false,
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
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Cache-Control", value: "no-store" },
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
