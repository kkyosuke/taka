export default {
  files: {
    "edge": "src/server/edge.ts",
  },
  cases: [
    ["edge", "      path === \"/api/billing/webhook\")", "      false)"],
    ["edge", "      path === \"/api/internal/billing\" ||", "      false ||"],
    ["edge", "  if (\n    method === \"POST\" &&\n    (path === \"/api/internal/schedules\" ||", "  if (\n    true &&\n    (path === \"/api/internal/schedules\" ||"],
    ["edge", "if (isDev || response.status >= 500) headers.set(\"X-Robots-Tag\", \"noindex, nofollow\");", "if (response.status >= 500) headers.set(\"X-Robots-Tag\", \"noindex, nofollow\");"],
    ["edge", "if (isDev || response.status >= 500) headers.set(\"X-Robots-Tag\", \"noindex, nofollow\");", "if (isDev) headers.set(\"X-Robots-Tag\", \"noindex, nofollow\");"],
    ["edge", "...(status >= 500 || noindex ? { \"X-Robots-Tag\": \"noindex, nofollow\" } : {}),", "...(status >= 500 ? { \"X-Robots-Tag\": \"noindex, nofollow\" } : {}),"],
    ["edge", "...(status >= 500 || noindex ? { \"X-Robots-Tag\": \"noindex, nofollow\" } : {}),", ""],
    ["edge", "if (isDev || env.TAKA_STAGE === \"prd\") {", "if (env.TAKA_STAGE === \"prd\") {"],
    ["edge", "      path === \"/onboarding-demo.mp4\" ||", "      false ||"],
    ["edge", "      path === \"/onboarding-demo.webm\")", "      false)"],
    ["edge", "path === \"/app\" ? \"(self)\" : \"()\"", "path === \"/\" ? \"(self)\" : \"()\""],
  ],
};
