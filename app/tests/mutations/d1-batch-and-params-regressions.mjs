export default {
  files: {
    access: "src/server/tasks/access.ts",
    plans: "src/server/plans/service.ts",
    schedules: "src/server/schedules/service.ts",
    calendar: "public/live/schedule-calendar.js",
    appJs: "../docs/mockups/app.js",
  },
  cases: [
    [
      "access",
      '      ownerUserId: sql<string>`${ownerBoard.ownerId}`.as("owner_user_id"),\n      projectId: projectMember.projectId,\n      boardId: projectMember.boardId,\n      role: projectMember.role,\n      ownerId: sql<string>`${targetBoard.ownerId}`.as("target_owner_id"),',
      '      ownerUserId: ownerBoard.ownerId,\n      projectId: projectMember.projectId,\n      boardId: projectMember.boardId,\n      role: projectMember.role,\n      ownerId: targetBoard.ownerId,',
    ],
    [
      "plans",
      ").inlineParams();\n  const fallback = sql`${planCatalog.free.limits[field]}`.inlineParams();",
      ");\n  const fallback = sql`${planCatalog.free.limits[field]}`;",
    ],
    [
      "schedules",
      "WHERE ${countSql} + ${revivableInMonthSql} > ${limitSql}",
      "WHERE ${countSql} + ${revivableInMonthSql} > 999999",
    ],
    [
      "calendar",
      "if (page === \"schedules\") {\n      if (!activeOnSchedules) enterSchedules();",
      "if (page === \"schedules\") {\n      if (false) enterSchedules();",
    ],
    [
      "calendar",
      "if (location.hash === \"#schedules\") {\n          if (!activeOnSchedules) enterSchedules();",
      "if (location.hash === \"#schedules\") {\n          enterSchedules();",
    ],
    [
      "appJs",
      "window.takaScheduleCalendar?.onRoute?.(page);",
      "/* skipped schedule calendar route sync */",
    ],
  ],
  tests: ["tests/db/d1-batch-and-params-regressions.test.ts"],
};
