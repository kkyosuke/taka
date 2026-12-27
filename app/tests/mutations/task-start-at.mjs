export default {
  files: {
    queries: "src/server/db/queries.ts",
    service: "src/server/tasks/service.ts",
    inbox: "src/server/tasks/inbox.ts",
    schedulePush: "src/server/notifications/schedule-push.ts",
    memberPush: "src/server/notifications/member-push.ts",
    delivery: "src/server/notifications/delivery.ts",
    pushSw: "public/push-sw.js",
    hayateTools: "src/server/tasks/hayate-tools.ts",
    hayateContexts: "src/server/tasks/hayate-contexts.ts",
    eligibility: "src/shared/dependency-eligibility.ts",
    reasons: "public/live/reasons.js",
  },
  cases: [
    // 1. Candidate gating & badge count
    [
      "queries",
      "or(isNull(task.startAt), lte(task.startAt, now)),",
      "undefined,",
    ],
    [
      "service",
      "or(isNull(task.stepStartAt), lte(task.stepStartAt, now)),\n        or(isNull(task.startAt), lte(task.startAt, now)),\n        visible,",
      "or(isNull(task.stepStartAt), lte(task.stepStartAt, now)),\n        visible,",
    ],
    [
      "service",
      "or(isNull(task.stepStartAt), lte(task.stepStartAt, now)),\n          or(isNull(task.startAt), lte(task.startAt, now)),",
      "or(isNull(task.stepStartAt), lte(task.stepStartAt, now)),",
    ],
    // 2. Claim, completeOwnTask, and atomic SQL gates
    [
      "service",
      "if (kind === \"claim\" && current.startAt && current.startAt > now)",
      "if (false && current.startAt && current.startAt > now)",
    ],
    [
      "service",
      "const taskStartReady = sql`(start_at IS NULL OR start_at <= ${occurredAt.getTime()})`;",
      "const taskStartReady = sql`1 = 1`;",
    ],
    [
      "service",
      "if (current.startAt && current.startAt > now)",
      "if (false && current.startAt && current.startAt > now)",
    ],
    // 3. writeTask / saveRequest validation, immutability, idempotency, and retry inheritance
    [
      "service",
      "if (hasStartAtInput && (rawMeta.scheduleId !== null || rawMeta.flowStep !== null))\n    forbidden();",
      "if (false && hasStartAtInput)\n    forbidden();",
    ],
    [
      "service",
      "if (current.status !== \"pending\" && hasStartAtInput)\n    conflict();",
      "if (false && hasStartAtInput)\n    conflict();",
    ],
    [
      "service",
      "if (hasStartAtInput || hasDueOnInput) {\n    const nextStartAt = hasStartAtInput ? (attrs.startAt ?? null) : rawMeta.startAt;\n    const nextDueOn = hasDueOnInput ? (attrs.dueOn ?? null) : rawMeta.dueOn;\n    const rangeError = validateStartAtAgainstDueOn(nextStartAt?.getTime() ?? null, nextDueOn);\n    if (rangeError) bad(rangeError);\n  }",
      "void hasDueOnInput;",
    ],
    [
      "service",
      "const startRangeError = validateStartAtAgainstDueOn(\n    attrs.startAt?.getTime() ?? null,\n    attrs.dueOn ?? null,\n  );\n  if (startRangeError) bad(startRangeError);",
      "void validateStartAtAgainstDueOn;",
    ],
    [
      "service",
      "(saved.startAt?.getTime() ?? null) !== (attrs.startAt?.getTime() ?? null) ||",
      "false ||",
    ],
    [
      "service",
      "if (hasStartAtInput || hasDueOnInput) {\n      const nextStartAt = hasStartAtInput ? (attrs.startAt ?? null) : rawExisting.startAt;\n      const nextDueOn = hasDueOnInput ? (attrs.dueOn ?? null) : rawExisting.dueOn;\n      const rangeError = validateStartAtAgainstDueOn(nextStartAt?.getTime() ?? null, nextDueOn);\n      if (rangeError) bad(rangeError);\n    }",
      "void hasDueOnInput;",
    ],
    [
      "service",
      "startAt: !rawRetrySource?.scheduleId ? current.startAt : null,",
      "startAt: null,",
    ],
    // 4. Inbox overdue clock & return field
    [
      "inbox",
      "coalesce(${task.startAt}, 0)",
      "0",
    ],
    [
      "inbox",
      "scheduledAt: work.scheduledAt, stepStartAt: work.stepStartAt, startAt: work.startAt,",
      "scheduledAt: work.scheduledAt, stepStartAt: work.stepStartAt, startAt: sql<Date | null>`NULL`.as(\"start_at\"),",
    ],
    // 5. Overdue notifications (push, member push, email, service worker copy)
    [
      "schedulePush",
      "      and(\n        isNull(task.scheduledAt),\n        isNull(task.stepStartAt),\n        isNotNull(task.startAt),\n        lte(task.startAt, windowEnd),\n        sql`max(${task.startAt}, ${task.createdAt}) > ${now - HOUR - DAY}`,\n        sql`max(${task.startAt}, ${task.createdAt}) <= ${now - HOUR}`,\n      ),",
      "      sql`0 = 1`,",
    ],
    [
      "schedulePush",
      "if (row && row.scheduleId === null) {",
      "if (false) {",
    ],
    [
      "memberPush",
      "...(row && row.scheduleId === null ? { oneOff: true as const } : {}),",
      "",
    ],
    [
      "delivery",
      "if (recipient.scheduleId === null) {",
      "if (false) {",
    ],
    [
      "pushSw",
      "if (oneOff === true) {",
      "if (false) {",
    ],
    // 6. Hayate, dependency eligibility, and reasons.js
    [
      "hayateTools",
      "t.startAt?.getTime() ?? -Infinity,",
      "-Infinity,",
    ],
    [
      "hayateTools",
      "const startRef = scheduledRef ?? t.startAt;",
      "const startRef = scheduledRef;",
    ],
    [
      "hayateContexts",
      "...(match.startAt ? { startAt: match.startAt } : {}),",
      "",
    ],
    [
      "eligibility",
      "(input.startAt && input.startAt > now)",
      "false",
    ],
    [
      "reasons",
      "t.startAt ? Date.parse(t.startAt) : -Infinity,",
      "-Infinity,",
    ],
  ],
};
