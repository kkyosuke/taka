export default {
  files: {
    edge: "src/server/edge.ts",
    worker: "worker.js",
    assetsHeaders: "assets.headers",
    nextConfig: "next.config.ts",
    gitleaks: "../.gitleaks.toml",
    testScan: "../infra/ci/test-scan.sh",
    planSchema: "src/server/db/schema/plan.ts",
    instructionsSchema: "src/server/db/schema/instructions.ts",
  },
  cases: [
    ["edge", "if (original.status === 101) return original;", "if (false) return original;"],
    [
      "edge",
      "/(?:^|;)\\s*frame-ancestors\\s+'none'(?:\\s*;|$)/i.test(csp) ? \"DENY\" : \"SAMEORIGIN\"",
      "\"SAMEORIGIN\"",
    ],
    [
      "edge",
      "function denied(status: number, code: string, noindex = false) {\n  return applySecurityHeaders(",
      "function denied(status: number, code: string, noindex = false) {\n  return ((r: Response, _p: string, _d: boolean) => r)(",
    ],
    [
      "worker",
      "return applySecurityHeaders(await probeGateway(request, env), pathname, isDev);",
      "return probeGateway(request, env);",
    ],
    [
      "worker",
      "return applySecurityHeaders(await probeLiveGateway(request, env), pathname, isDev);",
      "return probeLiveGateway(request, env);",
    ],
    [
      "worker",
      "return applySecurityHeaders(await handleLiveWebSocket(request, env, { ctx }), pathname, isDev);",
      "return handleLiveWebSocket(request, env, { ctx });",
    ],
    [
      "assetsHeaders",
      "/*\n  X-Content-Type-Options: nosniff",
      "/*\n  # X-Content-Type-Options: nosniff",
    ],
    [
      "assetsHeaders",
      "/_next/static/*\n  Cache-Control: public, max-age=31536000, immutable",
      "/_next/static/*\n  Cache-Control: no-store",
    ],
    [
      "assetsHeaders",
      "/onboarding-demo.webp\n  Cache-Control: public, max-age=86400, stale-while-revalidate=604800",
      "/onboarding-demo.webp\n  Cache-Control: no-store",
    ],
    [
      "nextConfig",
      "source: \"/invite/:path*\",",
      "source: \"/invite-disabled/:path*\",",
    ],
    [
      "nextConfig",
      "{ key: \"Referrer-Policy\", value: \"no-referrer\" },",
      "{ key: \"Referrer-Policy\", value: \"same-origin\" },",
    ],
    [
      "gitleaks",
      "GEMINI_API_KEY|AI_GATEWAY_TOKEN|TAKA_GITHUB_CLIENT_SECRET",
      "GEMINI_API_KEY",
    ],
    [
      "testScan",
      "\"AI_GATEWAY_TOKEN=$(openssl rand -hex 24)\" \"TAKA_GITHUB_CLIENT_SECRET=$(openssl rand -hex 24)\"",
      "\"TAKA_CRON_SECRET=$(openssl rand -hex 24)\"",
    ],
    [
      "planSchema",
      "check(\"board_plan_tier\", sql`${t.tier} IS NULL OR ${t.tier} IN ('free', 'pro', 'premium')`),",
      "",
    ],
    [
      "planSchema",
      "check(\n      \"board_plan_canonical_tier\",\n      sql`${t.planTier} IS NULL OR ${t.planTier} IN ('free', 'pro', 'premium', 'apex')`,\n    ),",
      "",
    ],
    [
      "planSchema",
      "check(\n      \"board_plan_code\",\n      sql`${t.planCode} IS NULL OR ${t.planCode} IN ('free', 'standard', 'pro', 'apex')`,\n    ),",
      "",
    ],
    [
      "instructionsSchema",
      "check(\"instruction_extra_hooks\", sql`${t.extraHooks} IS NULL OR json_type(${t.extraHooks}) = 'object'`),",
      "",
    ],
  ],
};
