import type { NextConfig } from "next";

const config: NextConfig = {
  devIndicators: false,
  serverExternalPackages: ["better-auth", "@better-auth/passkey"],
};
export default config;
