export default {
  files: {
    "push": "src/server/notifications/push.ts",
    "queries": "src/server/db/queries.ts",
    "reminder": "src/server/notifications/schedule-push.ts",
  },
  cases: [
    ["reminder", "lte(task.scheduledAt, new Date(now - HOUR))", "lte(task.scheduledAt, new Date(now - HOUR - 1))"],
    ["reminder", "gt(task.scheduledAt, new Date(now - HOUR - DAY))", "gte(task.scheduledAt, new Date(now - HOUR - DAY))"],
    ["reminder", "readyCandidate(new Date(now), scope)", "scope"],
    ["reminder", "lte(sub.registeredAt, slot.dueAt)", "undefined"],
    ["reminder", "channelEnabled(db, slot.userId, \"push\", \"schedule_overdue\", slot.dueAt)", "undefined"],
    ["reminder", "gte(queue.signalAt, now - pushTtlSeconds * 1000)", "isNotNull(queue.signalAt)"],
    ["push", "channelEnabled(db, job.userId, \"push\", \"question\", taskEvent.occurredAt)", "undefined"],
    ["push", "url.hostname === \"jmt17.google.com\"", "url.hostname.endsWith(\".google.com\")"],
    ["push", "[A-Za-z0-9_:-]+$", "[A-Za-z0-9_:-]*$"],
    ["queries", "isNull(task.ownerCompletedAt),", "undefined,"],
    ["queries", "AND pt.owner_completed_at IS NULL", "AND 1 = 1"],
    ["reminder", "return row?.assignedToOwner ? { taskId: taken.taskId, assignedToOwner: true as const } : taken;", "return taken;"],
    ["push", "if (!tokenPromise) {", "if (true) {"],
  ],
};
