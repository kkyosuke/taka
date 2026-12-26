export default {
  files: {
    "alerts": "src/server/alerts.ts",
    "diagnostic": "src/server/tasks/ask.ts",
    "health": "src/server/health.ts",
    "metrics": "src/server/metrics.ts",
    "monitor": "src/server/admin/service.ts",
  },
  cases: [
    ["alerts", "errors*10>=total", "errors*10>total"],
    ["alerts", "trailing>=3", "trailing>=2"],
    ["metrics", "Math.ceil(n*p)", "Math.floor(n*p)"],
    ["metrics", "body.consent!==true", "false"],
    ["metrics", "!feedbackValues.includes(outcome)", "false"],
    ["metrics", "${n}>=5", "${n}>=4"],
    ["health", "now - row.seen >= limit", "now - row.seen > limit"],
    ["monitor", "action === \"diagnose\" && actor.role !== \"admin\"", "false"],
    ["diagnostic", "response.status === 429", "false"],
    ["alerts", "if (!includeList) return { at:now, jobs, incidents:[] as Incident[] };", "if (false) return { at:now, jobs, incidents:[] as Incident[] };"],
  ],
};
