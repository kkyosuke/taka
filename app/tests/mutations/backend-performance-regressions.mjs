export default {
  files: {
    schedulePush: "src/server/notifications/schedule-push.ts",
    memberPush: "src/server/notifications/member-push.ts",
    delivery: "src/server/notifications/delivery.ts",
    eventPush: "src/server/notifications/event-push.ts",
    inbox: "src/server/tasks/inbox.ts",
    tasksService: "src/server/tasks/service.ts",
    health: "src/server/health.ts",
    schedulesService: "src/server/schedules/service.ts",
    plansService: "src/server/plans/service.ts",
    instructionLearning: "src/server/tasks/instruction-learning.ts",
    profileIconRoute: "src/app/api/account/profile-icon/route.ts",
    billingCheckoutRoute: "src/app/api/billing/checkout/route.ts",
    tasksRoute: "src/app/api/tasks/[[...path]]/route.ts",
    projects: "src/server/tasks/projects.ts",
  },
  cases: [
    [
      "schedulePush",
      "        isNull(task.scheduledAt),\n        isNotNull(task.stepStartAt),\n        lte(task.stepStartAt, windowEnd),",
      "        isNull(task.scheduleId),\n        isNotNull(task.stepStartAt),\n        lte(task.stepStartAt, windowEnd),",
    ],
    [
      "schedulePush",
      "  const [, , rows] = await db.batch([\n    db.delete(queue).where(lte(queue.dueAt, now - DAY)),\n    db.insert(queue).select(unseen).onConflictDoNothing(),\n    db.select({ job: queue, userId: sub.userId })",
      "  await db.delete(queue).where(lte(queue.dueAt, now - DAY));\n  const [, rows] = await db.batch([\n    db.insert(queue).select(unseen).onConflictDoNothing(),\n    db.select({ job: queue, userId: sub.userId })",
    ],
    [
      "memberPush",
      '  const withState = topic === "question"\n    ? base.innerJoin(taskState, eq(taskState.taskId, task.id))\n    : base;',
      "  const withState = base.innerJoin(taskState, eq(taskState.taskId, task.id));",
    ],
    [
      "memberPush",
      "  const [, , , , , rows] = await db.batch([\n    db.delete(queue).where(lte(queue.dueAt, now - DAY - pushTtlSeconds * 1000)),",
      "  await db.delete(queue).where(lte(queue.dueAt, now - DAY - pushTtlSeconds * 1000));\n  const [, , , , rows] = await db.batch([",
    ],
    [
      "delivery",
      '  const withState = topic === "question"\n    ? base.innerJoin(taskState, eq(taskState.taskId, task.id))\n    : base;',
      "  const withState = base.innerJoin(taskState, eq(taskState.taskId, task.id));",
    ],
    [
      "eventPush",
      "  const [, rows] = await db.batch([\n    db.delete(queue).where(and(\n      isNotNull(queue.eventId), lte(queue.dueAt, now - DAY - pushTtlSeconds * 1000),\n    )),",
      "  await db.delete(queue).where(and(\n    isNotNull(queue.eventId), lte(queue.dueAt, now - DAY - pushTtlSeconds * 1000),\n  ));\n  const [rows] = await db.batch([",
    ],
    [
      "inbox",
      "  const boardScope = shared?.projects.length\n    ? and(\n        sql`${task.boardId} IN (SELECT value FROM json_each(${JSON.stringify(sharedBoardIds)}))`,\n        sql`${task.projectId} IN (SELECT value FROM json_each(${JSON.stringify(sharedProjectIds)}))`,\n      )\n    : eq(task.boardId, boardId);\n\n  const work = db.select({\n    id: task.id, title: task.title, priority: task.priority, version: taskState.version,\n    scheduleId: task.scheduleId, scheduledAt: task.scheduledAt, stepStartAt: task.stepStartAt, startAt: task.startAt,\n    reason: reason.as(\"reason\"), since: since.as(\"since\"), rank: priorityOrder.as(\"priority_rank\"),\n  }).from(task)\n    .innerJoin(taskState, eq(taskState.taskId, task.id))\n    .leftJoin(taskCandidate, eq(taskCandidate.taskId, task.id))\n    .where(and(\n      boardScope,\n      isNull(task.cancelledAt),\n      isNull(task.ownerCompletedAt),\n      sql`NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = ${task.id} AND e.kind = 'complete')`,\n      sharedMatch ?? ownMatch,",
      "  const boardScope = shared?.projects.length\n    ? sql`${task.boardId} IN (SELECT value FROM json_each(${JSON.stringify([...new Set([boardId, ...sharedBoardIds])])}))`\n    : eq(task.boardId, boardId);\n\n  const work = db.select({\n    id: task.id, title: task.title, priority: task.priority, version: taskState.version,\n    scheduleId: task.scheduleId, scheduledAt: task.scheduledAt, stepStartAt: task.stepStartAt, startAt: task.startAt,\n    reason: reason.as(\"reason\"), since: since.as(\"since\"), rank: priorityOrder.as(\"priority_rank\"),\n  }).from(task)\n    .innerJoin(taskState, eq(taskState.taskId, task.id))\n    .leftJoin(taskCandidate, eq(taskCandidate.taskId, task.id))\n    .where(and(\n      boardScope,\n      isNull(task.cancelledAt),\n      isNull(task.ownerCompletedAt),\n      sql`NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = ${task.id} AND e.kind = 'complete')`,\n      sharedMatch ? or(ownMatch, sharedMatch) : ownMatch,",
    ],
    [
      "inbox",
      "  const sharedGroups = await inboxQueries(db, actor, now, shared).counts;\n  return summarize(mergeGroupCounts(groups, sharedGroups), rules.version);",
      "  const [sharedGroups, [mergedRules]] = await db.batch([inboxQueries(db, actor, now, shared).counts, instructionVersion(db, actor.boardId)]);\n  return summarize(mergeGroupCounts(groups, sharedGroups), mergedRules.version);",
    ],
    [
      "tasksService",
      "      waitingScheduledChild: sql<boolean>`CASE WHEN ${task.cancelledAt} IS NULL AND ${task.ownerCompletedAt} IS NULL AND ${taskState.status} = 'in_progress' AND ${taskState.paused} = 0 AND coalesce(${taskState.stallAt}, ${taskState.updatedAt} + ${HOUR}) <= ${now.getTime()} THEN ${waitingScheduledChild(now)} ELSE 0 END`",
      "      waitingScheduledChild: sql<boolean>`${waitingScheduledChild(now)}`",
    ],
    [
      "tasksService",
      "    const chunkResults =\n      chunkQueries.length === 1\n        ? [await chunkQueries[0]!]\n        : await db.batch(\n            chunkQueries as [typeof chunkQueries[0], ...typeof chunkQueries[0][]],\n          );",
      "    const chunkResults = [];\n    for (const q of chunkQueries) chunkResults.push(await q);",
    ],
    [
      "health",
      "      waitingScheduledChild: sql<boolean>`CASE WHEN ${state.status} = 'in_progress' AND ${state.paused} = 0 AND coalesce(${state.stallAt}, ${state.updatedAt} + ${HOUR}) <= ${now.getTime()} THEN ${waitingScheduledChild(now)} ELSE 0 END`",
      "      waitingScheduledChild: sql<boolean>`${waitingScheduledChild(now)}`",
    ],
    [
      "schedulesService",
      "  const [ownRows, sharedProjectRows] = await db.batch([\n    scheduleHistoriesQuery(db, { boardId: actor.boardId }),\n    listUserSharedProjectsQuery(db, actor.userId),\n  ]);",
      "  const ownRows = await scheduleHistoriesQuery(db, { boardId: actor.boardId });\n  const sharedProjectRows = await listUserSharedProjectsQuery(db, actor.userId);",
    ],
    [
      "plansService",
      "  await db.batch(statements as [typeof statements[0], ...typeof statements[0][]]);",
      "  for (const stmt of statements) await stmt;",
    ],
    [
      "instructionLearning",
      "    const [[boardRow], [planRow], [setting], [targetTask], changeReplies] = await db.batch([\n      db.select({ ownerId: board.ownerId })\n        .from(board)\n        .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))\n        .where(and(eq(board.id, boardId), isNull(userRestriction.userId))),",
      "    const [boardRow] = await db.select({ ownerId: board.ownerId })\n      .from(board)\n      .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))\n      .where(and(eq(board.id, boardId), isNull(userRestriction.userId)));\n    const [[planRow], [setting], [targetTask], changeReplies] = await db.batch([",
    ],
    [
      "profileIconRoute",
      "    const [acceptedRows, [blocked], [row]] = await db.batch([\n      acceptedQuery(db, { userId }),\n      userRestrictionQuery(db, userId),\n      profileIconQuery(db, userId),\n    ]);",
      "    const acceptedRows = await acceptedQuery(db, { userId });\n    const [blocked] = await userRestrictionQuery(db, userId);\n    const [row] = await profileIconQuery(db, userId);",
    ],
    [
      "billingCheckoutRoute",
      "resolveSessionAccess(",
      "resolveActor(",
    ],
    [
      "tasksRoute",
      "      const [reminder, badgeCount] = await Promise.all([\n        takeScheduleNotice(db, actor, input),\n        pendingTodoBadgeCount(db, actor),\n      ]);",
      "      const reminder = await takeScheduleNotice(db, actor, input);\n      const badgeCount = await pendingTodoBadgeCount(db, actor);",
    ],
    [
      "projects",
      "resolveAgentProjectAccess(db, actor, id, ownerCtx)",
      "resolveAgentProjectAccess(db, actor, id)",
    ],
  ],
};
