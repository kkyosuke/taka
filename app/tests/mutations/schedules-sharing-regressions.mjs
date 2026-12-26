export default {
  files: {
    clock: "src/server/schedules/clock.ts",
    schedules: "src/server/schedules/service.ts",
    sharing: "src/server/tasks/sharing.ts",
  },
  cases: [
    // clock.ts: sweepDateStatus skew tolerance & calendar date validation
    ["clock", "export const SWEEP_CLOCK_SKEW_MS = 60_000;", "export const SWEEP_CLOCK_SKEW_MS = 0;"],
    ["clock", "  dayStart(date);\n  const current = jstDate(now);", "  const current = jstDate(now);"],
    ["clock", "  if (date > maxDate) bad();", "  if (false) bad();"],
    ["clock", "  return { date, today: date >= current };", "  return { date, today: date === current };"],
    // schedules/service.ts: loadVisibleScheduleDependsOn + summary depends_on masking + demoted member invalidation
    ["schedules", "  if (ownBoardId === undefined) return undefined;", "  if (!ownBoardId) return undefined;"],
    [
      "schedules",
      "          depends_on: r.workflow.depends_on.filter((depId) =>\n            Boolean(r.projectId && visibleDependsOnByProject?.get(r.projectId)?.has(depId)),\n          ),",
      "          depends_on: r.workflow.depends_on,",
    ],
    [
      "schedules",
      "  const memberInvalid = Boolean(\n    rawAssigneeUserId &&\n      activeMemberKeys &&\n      (!r.projectId || !activeMemberKeys.has(`${boardId}:${r.projectId}:${rawAssigneeUserId}`)),\n  );",
      "  const memberInvalid = false;",
    ],
    // schedules/service.ts: manageSchedule standalone agentId: null + early sharedProjectScope guard
    [
      "schedules",
      '  if (agentId === null && assignee !== "owner" && !hasRequestedUserId)',
      "  if (false)",
    ],
    [
      "schedules",
      "    if (sharedProjectScope && effectiveProjectId !== sharedProjectScope.projectId) forbidden();",
      "    if (false) forbidden();",
    ],
    [
      "schedules",
      "  if (effectiveSharedScope && projectId !== effectiveSharedScope.projectId) forbidden();",
      "  if (false) forbidden();",
    ],
    // schedules/service.ts: scheduleCalendar withdrawn pending, disabled schedule, demoted member, inactive AI
    [
      "schedules",
      '      if (row.status === "pending" && !row.ownerCompletedAt && !row.cancelledAt && !row.candidateTaskId) {',
      "      if (false) {",
    ],
    [
      "schedules",
      "        if (!history.revisions.at(-1)!.enabled) continue;",
      "        if (false) continue;",
    ],
    [
      "schedules",
      "          const memberInvalid = Boolean(\n            rawAssignedUserId &&\n              activeMemberKeys &&\n              (!r.projectId || !activeMemberKeys.has(`${history.boardId}:${r.projectId}:${rawAssignedUserId}`)),\n          );",
      "          const memberInvalid = false;",
    ],
    [
      "schedules",
      "          const activeTargetAgent = targetAgentId ? activeAgents.get(targetAgentId) : undefined;",
      "          const activeTargetAgent = targetAgentId ? { name: agentNames.get(targetAgentId) ?? null, proxyProjectId: null } : undefined;",
    ],
    // sharing.ts: createEmailInvitation cause inspection & updateProjectPreferences conditional patch
    [
      "sharing",
      "if (error instanceof Error && /UNIQUE/i.test(String(error.cause ?? error.message))) {",
      "if (error instanceof Error && /UNIQUE/i.test(error.message)) {",
    ],
    [
      "sharing",
      "        ...(hasPushEnabled\n          ? { pushEnabled: desiredPushEnabled, pushUpdatedAt: nextPushUpdatedAt }\n          : {}),",
      "        pushEnabled: desiredPushEnabled,\n        pushUpdatedAt: nextPushUpdatedAt,",
    ],
  ],
};
