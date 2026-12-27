export default {
  files: {
    service: "src/server/tasks/service.ts",
    schedules: "src/server/schedules/service.ts",
    requestsUi: "public/live/requests.js",
    planEditorUi: "public/live/plan-editor.js",
  },
  cases: [
    // Web saveRequest: viewer must be rejected with 403 before input validation
    [
      "service",
      "      if (migrationProject.boardId !== boardId) {\n        if (!canEditProjectTasks(migrationProject.role)) forbidden();",
      "      if (migrationProject.boardId !== boardId) {\n        if (false) forbidden();",
    ],
    // MCP writeTask: viewer AI must be rejected with 403 before status checks
    [
      "service",
      "    if (migrationProject.shared) {\n      if (!canEditProjectTasks(migrationProject.role)) forbidden();",
      "    if (migrationProject.shared) {\n      if (false) forbidden();",
    ],
    // MCP writeTask: in-progress task rejected before allocating proxy agent
    [
      "service",
      "      if (current.status !== \"pending\") {\n        throw new TaskError(409, \"着手済みまたは終了済みのタスクは共有プロジェクトへ移動できません。\");",
      "      if (false) {\n        throw new TaskError(409, \"着手済みまたは終了済みのタスクは共有プロジェクトへ移動できません。\");",
    ],
    // Blocker guards: child, dependent task, dependent schedule, duplicate, retry, followup
    [
      "service",
      "  if (blockers?.hasChild) {\n    throw new TaskError(409, \"サブタスクがあるため、共有プロジェクトへ移動できません。\");\n  }",
      "  if (false) {\n    throw new TaskError(409, \"サブタスクがあるため、共有プロジェクトへ移動できません。\");\n  }",
    ],
    [
      "service",
      "  if (blockers?.hasDependentTask) {\n    throw new TaskError(409, \"他のタスクの先行タスクになっているため、共有プロジェクトへ移動できません。\");\n  }",
      "  if (false) {\n    throw new TaskError(409, \"他のタスクの先行タスクになっているため、共有プロジェクトへ移動できません。\");\n  }",
    ],
    [
      "service",
      "  if (blockers?.hasDependentSchedule) {\n    throw new TaskError(409, \"定期予定の先行タスクになっているため、共有プロジェクトへ移動できません。\");\n  }",
      "  if (false) {\n    throw new TaskError(409, \"定期予定の先行タスクになっているため、共有プロジェクトへ移動できません。\");\n  }",
    ],
    [
      "service",
      "  if (rawTask.duplicateOf !== null || blockers?.hasDuplicateMember) {\n    throw new TaskError(",
      "  if (false) {\n    throw new TaskError(",
    ],
    [
      "service",
      "  if (rawTask.retryOf !== null || blockers?.hasRetryChild) {\n    throw new TaskError(409, \"再実行の履歴と紐付いているため、共有プロジェクトへ移動できません。\");\n  }",
      "  if (false) {\n    throw new TaskError(409, \"再実行の履歴と紐付いているため、共有プロジェクトへ移動できません。\");\n  }",
    ],
    [
      "service",
      "  if (blockers?.hasFollowup) {\n    throw new TaskError(409, \"提案から作成されたタスクのため、共有プロジェクトへ移動できません。\");\n  }",
      "  if (false) {\n    throw new TaskError(409, \"提案から作成されたタスクのため、共有プロジェクトへ移動できません。\");\n  }",
    ],
    // Atomic SQL guards inside DELETE FROM task (TOCTOU protection)
    [
      "service",
      "      ? projectAccessExistsSql(actor.userId!, targetBoardId, targetProjectId, \"edit\")",
      "      ? projectAccessExistsSql(actor.userId!, targetBoardId, targetProjectId, \"view\")",
    ],
    [
      "service",
      "          targetMemberUserId,\n          actor.agentId!,\n          \"edit\",\n        );",
      "          targetMemberUserId,\n          actor.agentId!,\n          \"view\",\n        );",
    ],
    [
      "service",
      "          sql`(${storageLimitSql} IS NULL OR (SELECT coalesce(sum(size), 0) FROM task_attachment WHERE board_id = ${targetBoardId}) + ${totalAttachmentBytes} <= ${storageLimitSql})`,",
      "          sql`1 = 1`,",
    ],
    // Attachment restoration must recreate attachments on the target board
    [
      "service",
      "  const restoreAttachments = attachments.map((att) =>",
      "  const restoreAttachments = ([] as typeof attachments).map((att) =>",
    ],
    // Assignee conversion: self-assigned -> member-assigned, own AI -> proxy AI
    [
      "service",
      "      nextAssignedToOwner = true;\n      nextAssignedUserId = resolvedHuman.isBoardOwner ? null : resolvedHuman.userId;",
      "      nextAssignedToOwner = false;\n      nextAssignedUserId = null;",
    ],
    [
      "service",
      "      nextAssignedAgentId = resolvedAgent.agentId;\n      assigneeGuardSql = resolvedAgent.guardSql;",
      "      nextAssignedAgentId = null;\n      assigneeGuardSql = undefined;",
    ],
    // Member attribution recorded on migrated request
    [
      "service",
      "  const nextRequestedByUserId = mode === \"request\" ? actor.userId! : null;",
      "  const nextRequestedByUserId = null;",
    ],
    // Schedule guards: moving existing own-board schedule into shared project must return 403 (not 404)
    [
      "schedules",
      "      if (edit && !effectiveSharedScope && actor.agentId) {\n        const sharedTarget = await resolveAgentProjectAccess(db, actor, input.project_id);\n        if (sharedTarget?.shared) {",
      "      if (false && edit && !effectiveSharedScope && actor.agentId) {\n        const sharedTarget = await resolveAgentProjectAccess(db, actor, input.project_id);\n        if (sharedTarget?.shared) {",
    ],
    [
      "schedules",
      "    if (!sharedProjectScope && input.project_id) {\n      const targetProjectAccess = await resolveProjectAccess(db, actor, input.project_id);\n      if (targetProjectAccess && targetProjectAccess.boardId !== actor.boardId) {",
      "    if (false && !sharedProjectScope && input.project_id) {\n      const targetProjectAccess = await resolveProjectAccess(db, actor, input.project_id);\n      if (targetProjectAccess && targetProjectAccess.boardId !== actor.boardId) {",
    ],
    // UI filtering guards
    [
      "requestsUi",
      "  const selectableProjects =\n    !task && parentRow && !parentRow.raw?.sharedProject\n      ? projects.filter((p) => !p.shared)\n      : projects;",
      "  const selectableProjects = projects;",
    ],
    [
      "planEditorUi",
      "    : plan\n      ? editableProjects.filter((p) => !p.shared)\n      : editableProjects;",
      "    : editableProjects;",
    ],
    // Tag migration guards and writes
    [
      "service",
      "        const attrs = await taskFields(db, targetActor, input, true, migrationProject.projectId);\n        if (\"tagRevision\" in input && !(\"tagIds\" in input)) bad();",
      "        const attrs = await taskFields(db, targetActor, input, true, migrationProject.projectId);\n        if (false) bad();",
    ],
    [
      "service",
      "        attachmentGuard,\n        tags?.guard,",
      "        attachmentGuard,\n        undefined,",
    ],
    [
      "service",
      "  const tagWrites = tags ? [...tags.links(taskId)] : [];",
      "  const tagWrites = [] as ReturnType<NonNullable<typeof tags>[\"links\"]>[number][];",
    ],
  ],
};
