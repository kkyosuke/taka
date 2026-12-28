export default {
  files: {
    service: "src/server/tasks/service.ts",
    schedules: "src/server/schedules/service.ts",
    detail: "public/live/detail.js",
  },
  cases: [
    // 1. AND-merge gate requires ALL lanes of previous stage completed
    [
      "service",
      ") = ${lane.expectedPrevCount}`",
      ") >= 1`",
      "parallel-workflows",
    ],
    // 2. AND-merge gate requires actual 'complete' events (not just existing sibling rows)
    [
      "service",
      "WHERE se.task_id = sibling.id AND se.kind = 'complete'",
      "WHERE 1 = 1",
      "parallel-workflows",
    ],
    // 3. Explicit lane agent_id resolves target board agent
    [
      "service",
      "AND a.id = ${lane.agentId}",
      "AND 1 = 0",
      "parallel-workflows",
    ],
    // 4. Parallel workflow stages take stage spawner path rather than legacy sequential steps
    [
      "service",
      "if (effectiveWorkflow?.stages?.length) {\n      usesStages = true;",
      "if (false && effectiveWorkflow?.stages?.length) {\n      usesStages = true;",
      "parallel-workflows",
    ],
    // 5. Cross-board move blocks parallel workflow with board-local lane agent_id
    [
      "service",
      "if (workflowAgentIds(rawTask.workflow).length > 0) {",
      "if (false) {",
      "parallel-workflows",
    ],
    // 6. Owner-assigned schedule cannot have parallel workflow stages
    [
      "schedules",
      "if (assigneeKind === \"owner\" && countWorkflowLanes(effectiveWorkflow) > 0)",
      "if (false)",
      "parallel-workflows",
    ],
    // 7. W02 DAG renders parallel Fan-out / Fan-in view when hasParallel is true
    [
      "detail",
      "const hasParallel = stages.some((s) => s.lanes.length > 1);",
      "const hasParallel = false;",
      "parallel-workflows",
    ],
  ],
};
