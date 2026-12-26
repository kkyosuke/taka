export default {
  files: {
    "appBadge": "public/live/app-badge.js",
    "service": "src/server/tasks/service.ts",
  },
  cases: [
    ["appBadge", "if (normalized === lastCount) return normalized;", "if (false) return normalized;"],
    ["appBadge", "if (normalized > 0) {", "if (normalized >= 0) {"],
    ["appBadge", "lastCount = undefined;", "lastCount = 1;"],
    ["service", "or(isNull(snooze.until), lte(snooze.until, now)),", "sql`1=1`,"],
    ["service", "or(isNull(task.scheduledAt), lte(task.scheduledAt, now)),", "sql`1=1`,"],
  ],
};
