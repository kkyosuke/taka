export default {
  files: {
    schedules: "src/server/schedules/service.ts",
    tasks: "src/server/tasks/service.ts",
  },
  cases: [
    ["tasks", "eq(taskState.version, version),", ""],
    ["tasks", "isNotNull(task.scheduleId),", ""],
    ["tasks", "eq(task.assignedAgentId, effectiveAgentId),", ""],
    ["tasks", "eq(taskState.assigneeId, effectiveAgentId),", ""],
    // Anchor to the scheduled run. Web deletion also compares assignmentVersion.
    ["tasks", "eq(taskState.version, version),\n      eq(task.assignmentVersion, assignmentVersion),",
      "eq(taskState.version, version),"],
    ["tasks", "inArray(taskState.status, [\"in_progress\", \"waiting_for_input\"]),", "eq(taskState.status, \"in_progress\"),"],
    ["tasks", "const depth = tree.depth;", "const depth = 0;"],
    ["tasks", "cancelledSubtaskCount = results.reduce((count, level) => count + level.length, 0)", "cancelledSubtaskCount = results[0]?.length ?? 0"],
    [
      "tasks",
      "          exists(db.select({ id: taskCandidate.taskId }).from(taskCandidate).where(eq(taskCandidate.taskId, id))),",
      "",
    ],
    [
      "schedules",
      "const preservesStepDelegations = Boolean(prior?.workflow && sameStepDelegations(prior.workflow, normalizedInputWorkflow));",
      "const preservesStepDelegations = false;",
      "mcp-step-starts",
    ],
    [
      "schedules",
      "if (prevStages.length !== nextStages.length) return false;",
      "if (false && prevStages.length !== nextStages.length) return false;",
      "mcp-step-starts",
    ],
    [
      "schedules",
      "if (pLanes[l]!.title !== nLanes[l]!.title) return false;",
      "if (false && pLanes[l]!.title !== nLanes[l]!.title) return false;",
      "mcp-step-starts",
    ],
    [
      "schedules",
      "if ((pLanes[l]!.agent_id ?? null) !== (nLanes[l]!.agent_id ?? null)) return false;",
      "if (false && (pLanes[l]!.agent_id ?? null) !== (nLanes[l]!.agent_id ?? null)) return false;",
      "mcp-step-starts",
    ],
    [
      "schedules",
      "if (effectiveAgentId && !preservesStepDelegations && (ids.some(id => id !== effectiveAgentId) ||",
      "if (effectiveAgentId && (ids.some(id => id !== effectiveAgentId) ||",
      "mcp-step-starts",
    ],
  ],
};
