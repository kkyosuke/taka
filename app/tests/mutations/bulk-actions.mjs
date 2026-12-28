export default {
  files: {
    bulk: "src/server/tasks/bulk.ts",
  },
  tests: ["tests/db/bulk-actions.test.ts"],
  cases: [
    ["bulk", "if (!actor.userId) forbidden();", "if (false) forbidden();"],
    ["bulk", "raw.length === 0 || raw.length > MAX_BULK_TASK_IDS", "raw.length === 0"],
    ["bulk", 'if (seen.has(id)) bad("同じタスクが重複して指定されています。");', ""],
    ["bulk", "if (!allowSet.has(key)) bad();", ""],
    ["bulk", 'projectAccessExistsSql(actor.userId!, access.boardId, sharedProjectId!, "edit")', 'projectAccessExistsSql(actor.userId!, access.boardId, sharedProjectId!, "view")'],
    ["bulk", "isNull(task.ownerCompletedAt),", ""],
    ["bulk", "sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id} AND kind = 'complete')`,", ""],
    ["bulk", 'if (nextIds.length > 10) bad("タグは 10 件まで設定できます。");', ""],
    ["bulk", "if (shared) {\n      payload.assignedUserId = actor.userId!;\n    } else {", "if (false) {\n      payload.assignedUserId = actor.userId!;\n    } else {"],
    ["bulk", 'if (mode === "replace") {', 'if (mode === "add") {'],
  ],
};
