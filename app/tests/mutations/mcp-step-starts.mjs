export default {
  files: {
    schedules: "src/server/schedules/service.ts",
    tasks: "src/server/tasks/service.ts",
  },
  cases: [
    ["tasks", "if (version !== 0) conflict();", ""],
    ["tasks", "isNotNull(task.scheduleId),", ""],
    ["tasks", "eq(task.assignedAgentId, effectiveAgentId),", ""],
    ["tasks", "eq(task.assignmentVersion, assignmentVersion),", ""],
    [
      "tasks",
      "eq(task.assignmentVersion, assignmentVersion),\n      exists(db.select({ id: taskCandidate.taskId }).from(taskCandidate).where(eq(taskCandidate.taskId, id))),",
      "eq(task.assignmentVersion, assignmentVersion),",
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
