export default {
  files: {
    "aiLimit": "src/server/ai-limit.ts",
    "diagnostic": "src/server/tasks/ask.ts",
    "gateway": "src/server/intake-runner/gemini-gateway.ts",
  },
  cases: [
    ["aiLimit", "if (!userId) return \"unavailable\";", "if (false) return \"unavailable\";"],
    ["aiLimit", "if (!env.AI_LIMIT) return \"unavailable\";", "if (!env.AI_LIMIT) return \"allowed\";"],
    ["aiLimit", "?.success === true", "?.success !== false"],
    ["aiLimit", "return \"unavailable\";\n  }", "return \"allowed\";\n  }"],
    ["diagnostic", "if (limit === \"limited\") {", "if (false) {"],
    ["diagnostic", "if (limit === \"unavailable\") {", "if (false) {"],
    ["gateway", "if (status !== \"allowed\") {", "if (false) {"],
    ["gateway", "status === \"limited\" ? \"user_rate_limit\" : \"limit_unavailable\"", "\"user_rate_limit\""],
  ],
};
