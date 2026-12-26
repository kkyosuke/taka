export default {
  files: {
    service: "src/server/tasks/service.ts",
    hayateTools: "src/server/tasks/hayate-tools.ts",
    detail: "public/live/detail.js",
    planEditor: "public/live/plan-editor.js",
    timeline: "public/live/timeline.js",
  },
  cases: [
    // 1. One-off workflow runWorkflow coalescing & step spawning in service.ts
    [
      "service",
      "kind === \"claim\" && (current.scheduleId || current.workflow?.steps?.length) ? id : null;",
      "kind === \"claim\" && current.scheduleId ? id : null;",
    ],
    [
      "service",
      "const effectiveWorkflow = stepMeta?.revisionWorkflow ?? stepMeta?.taskWorkflow ?? null;",
      "const effectiveWorkflow = stepMeta?.revisionWorkflow ?? null;",
    ],
    [
      "service",
      "stepMeta?.scheduledAt ??\n      (kind === \"claim\" ? occurredAt : (stepMeta?.parentClaimedAt ?? null));",
      "stepMeta?.scheduledAt ?? null;",
    ],
    [
      "service",
      "AND a.id = coalesce(target.value, pilot.agent_id)",
      "AND a.id = pilot.agent_id",
    ],
    [
      "service",
      "if (!isScheduledStep && stepMeta?.taskWorkflow?.steps && nextStepIndex < stepMeta.taskWorkflow.steps.length) {",
      "if (false && !isScheduledStep && stepMeta?.taskWorkflow?.steps && nextStepIndex < stepMeta.taskWorkflow.steps.length) {",
    ],
    [
      "service",
      "coalesce((SELECT r.workflow FROM schedule_revision r\n              WHERE r.schedule_id=${task.scheduleId} AND r.effective_at=${task.revisionAt}), ${task.workflow})",
      "(SELECT r.workflow FROM schedule_revision r\n              WHERE r.schedule_id=${task.scheduleId} AND r.effective_at=${task.revisionAt})",
    ],
    // 2. Delegation permission & active step-agent guards in resolveTaskWorkflowWrite
    [
      "service",
      "const preservesStepDelegations = Boolean(\n    prior && workflow && sameStepDelegations(prior, workflow),\n  );",
      "const preservesStepDelegations = false;",
    ],
    [
      "service",
      "(stepAgentIds.some((id) => id !== effectiveAgentId) ||\n      prior?.step_agent_ids?.some((id) => id && id !== effectiveAgentId))",
      "(stepAgentIds.some((id) => id !== effectiveAgentId))",
    ],
    [
      "service",
      "if (!(await permission).length) forbidden();\n    delegationGuard = exists(permission);",
      "void permission;",
    ],
    [
      "service",
      ".where(and(activeAgentsOnBoard(boardId), inArray(agent.id, stepAgentIds)));",
      ".where(inArray(agent.id, stepAgentIds));",
    ],
    // 3. writeTask / saveRequest / assignTask / retryTask workflow guards
    [
      "service",
      "if (hasWorkflowInput && (rawMeta.scheduleId !== null || rawMeta.flowStep !== null))\n    forbidden();",
      "if (false) forbidden();",
    ],
    [
      "service",
      "(\"parentId\" in attrs || \"dependencyIds\" in attrs || hasWorkflowInput)",
      "(\"parentId\" in attrs || \"dependencyIds\" in attrs)",
    ],
    [
      "service",
      "else if (\"parentId\" in attrs && attrs.parentId !== null && rawMeta.workflow !== null) {\n    bad(\"子タスクの実行順が設定されているタスクはサブタスクにできません。\");\n  }",
      "",
    ],
    [
      "service",
      "if (current.workflow?.steps?.length)\n      throw new TaskError(409, \"子タスクの実行順が設定されているため、人担当に変更できません。\");",
      "",
    ],
    [
      "service",
      "JSON.stringify(saved.workflow ?? null) !== JSON.stringify(attrs.workflow ?? null)",
      "false",
    ],
    [
      "service",
      "if (rawExisting.quickRequest && input.workflow !== null)\n        bad(\"ざっくり依頼には子タスクの実行順を設定できません。\");",
      "",
    ],
    [
      "service",
      "else if (\"parentId\" in attrs && attrs.parentId !== null && rawExisting.workflow !== null) {\n      bad(\"子タスクの実行順が設定されているタスクはサブタスクにできません。\");\n    }",
      "",
    ],
    [
      "service",
      "!parentId && !ownerSentinel && !rawRetrySource?.scheduleId\n            ? (rawRetrySource?.workflow ?? null)\n            : null,",
      "null,",
    ],
    // 4. Hayate & UI workflow helpers
    [
      "hayateTools",
      "...(workflow.overlap ? { overlap: workflow.overlap } : {}),",
      "overlap: workflow.overlap,",
    ],
    [
      "detail",
      "const regularChildIds = task.runWorkflow?.steps?.length\n    ? task.childIds.filter((id) => !Number.isInteger(items.get(id)?.raw?.flowStep))\n    : task.childIds;",
      "const regularChildIds = task.childIds;",
    ],
    [
      "detail",
      "let chainStopped = task.status === \"cancelled\";",
      "let chainStopped = false;",
    ],
    [
      "planEditor",
      "const message = ssotValidate(stepStarts, scheduleRule);",
      "const message = null;",
    ],
    [
      "timeline",
      "flow.depends_on?.length && `先行タスク${flow.depends_on.length}件の完了を待つ`,",
      "flow.depends_on.length && `先行タスク${flow.depends_on.length}件の完了を待つ`,",
    ],
  ],
};
