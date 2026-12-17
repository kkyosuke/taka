import type { NextConfig } from "next";

const config: NextConfig = {
  devIndicators: false,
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
