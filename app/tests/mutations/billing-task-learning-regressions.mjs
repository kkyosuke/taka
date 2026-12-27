export default {
  files: {
    billingService: "src/server/billing/service.ts",
    tasksService: "src/server/tasks/service.ts",
    schedulesService: "src/server/schedules/service.ts",
    instructionLearning: "src/server/tasks/instruction-learning.ts",
    identity: "src/server/tasks/identity.ts",
    githubAccess: "src/app/api/account/github/access.ts",
    profileIconRoute: "src/app/api/account/profile-icon/route.ts",
  },
  cases: [
    [
      "billingService",
      "const conflictRecovered = !inserted;",
      "const conflictRecovered = saved.stripeCustomerId !== customerId;",
    ],
    [
      "billingService",
      '  const isInitialIncomplete =\n    effectiveStatus === "incomplete" || effectiveStatus === "incomplete_expired";',
      "  const isInitialIncomplete = false;",
    ],
    [
      "billingService",
      "          .from(board)\n          .where(and(eq(board.id, target.boardId), sql`changes() = 1`)),",
      "          .from(board)\n          .where(eq(board.id, target.boardId)),",
    ],
    [
      "billingService",
      "              lte(boardBilling.lastEventCreated, eventCreated),\n              sql`changes() = 1`,",
      "              lte(boardBilling.lastEventCreated, eventCreated),",
    ],
    [
      "billingService",
      "    eq(boardBilling.updatedAt, row.updatedAt),\n    eq(boardBilling.lastEventCreated, row.lastEventCreated),",
      "    sql`1 = 1`,",
    ],
    [
      "billingService",
      "          .from(boardBilling)\n          .where(and(eq(boardBilling.boardId, row.boardId), sql`changes() = 1`)),",
      "          .from(boardBilling)\n          .where(eq(boardBilling.boardId, row.boardId)),",
    ],
    [
      "billingService",
      "    for (const activeSub of activeSubs) {\n      await cancelSubscription(config, activeSub.id, fetchImpl);\n    }",
      "    await cancelSubscription(config, authoritative.id, fetchImpl);",
    ],
    [
      "tasksService",
      "      workflowWrite?.stepGuard,\n      ownerDepGuard,",
      "      workflowWrite?.stepGuard,\n      undefined,",
    ],
    [
      "tasksService",
      "        workflowWrite?.stepGuard,\n        updateOwnerDepGuard,",
      "        workflowWrite?.stepGuard,\n        undefined,",
    ],
    [
      "tasksService",
      "  const retryBoardGuardParts = [\n    shared ? projectAccessExistsSql(actor.userId, targetBoardId, sharedProjectId!, \"edit\") : undefined,\n    retryOwnerDepGuard,\n  ]",
      "  const retryBoardGuardParts = [\n    shared ? projectAccessExistsSql(actor.userId, targetBoardId, sharedProjectId!, \"edit\") : undefined,\n    undefined,\n  ]",
    ],
    [
      "schedulesService",
      "  if (prerequisites.length && (input.workflow || resuming)) {",
      "  if (prerequisites.length && input.workflow) {",
    ],
    [
      "schedulesService",
      "    stepGuard,\n    prerequisiteGuard,\n    serialGuard,",
      "    stepGuard,\n    undefined,\n    serialGuard,",
    ],
    [
      "schedulesService",
      "              (t.scheduled_at < ${now.getTime()} AND (t.owner_completed_at IS NOT NULL OR t.assigned_to_owner = 1))",
      "              (t.scheduled_at < ${now.getTime()} AND t.owner_completed_at IS NOT NULL)",
    ],
    [
      "schedulesService",
      "              OR (t.scheduled_at >= ${now.getTime()} AND t.assigned_to_owner = 1 AND t.assignment_version > 0 AND t.owner_completed_at IS NULL)",
      "              OR 0 = 1",
    ],
    [
      "instructionLearning",
      "                    .from(board)\n                    .where(and(eq(board.id, boardId), sql`changes() = 1`)),",
      "                    .from(board)\n                    .where(sql`0 = 1`),",
    ],
    [
      "identity",
      '  if (blocked) return "restricted";',
      '  if (false && blocked) return "restricted";',
    ],
    [
      "githubAccess",
      '  if (status === "restricted") return new Response(null, { status: 403, headers: privateHeaders });',
      '  if (false && status === "restricted") return new Response(null, { status: 403, headers: privateHeaders });',
    ],
    [
      "profileIconRoute",
      "    if (blocked || !isAccepted(acceptedRows)) return empty(403);",
      "    if (!isAccepted(acceptedRows)) return empty(403);",
    ],
  ],
};
